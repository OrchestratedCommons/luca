// SPDX-License-Identifier: Apache-2.0
//
// The presence-paint suite's own contract with the shared harness, proved without a served build.
//
// The step helpers live in `tests/e2e/vizgridWire.mjs`, and the harness guard only asserts that no suite keeps a
// second copy. `tests/e2e/presence-paint.e2e.mjs` runs on that harness; the obligations below are static properties
// of the suite source, so they are held here by static checks with a positive control (the suite really has the
// property, and the population is not empty) and a negative control (a deliberately wrong synthetic offender is
// reported by the same rule): a rule whose only witness is the passing case has never been shown to be able to fail.
//
// The suite is a Playwright script with top-level side effects (it opens a browser at import time), so it cannot be
// imported and exercised directly. Each check therefore reads the comment-stripped source and applies one named rule,
// the same discipline as `vizgridSuiteDecoder.guard.test.ts` and `vizgridSuiteHarness.guard.test.ts`.
//
// The static rules are tightened so each can fail on the variant it names: the final section must have no step that
// is inconclusive by construction; a positive `RES_COPY.subPixelReason` expectation is caught across newlines and
// past a `=== false` in a message; the reason must be selected from the derived value, not merely mentioned;
// `export const` / `export class` count as exports; the global held form must count pixels only inside the
// positive cells' projected rectangles and assert every positive cell paints; and the harness-import rule must show
// each imported name is used, not merely imported.
//
// The cell-scoped rules are both a static check on the suite (no whole-canvas `atAuthored` expectation; the pure
// census is defined, called and asserted on both arms) and a pure-function unit check that extracts the suite's own
// `cellCensus` source and runs it: a count over pixels outside the rectangles is refused, and a dropped positive
// cell is reported.

import { describe, expect, it } from 'vitest';
import { HARNESS, SUITE, expectCalls, read, stripComments } from './vizgridSuitePresencePaint.testSupport';

// ── 1. the suite IMPORTS the shared harness (it keeps no second copy of a helper) ─────────────────────────────

/** The helper names the suite must take from the harness rather than re-implement (the harness guard sweeps every
 *  file for a definition; this arm asserts the suite actually IMPORTS the ones it uses). `readCellDetailChoice`
 *  is not here: the suite reaches it only through `chooseCellDetail`, so importing it would be a dead import. */
const REQUIRED_IMPORTS = [
  'requireStepPayload',
  'expectedStepOutcome',
  'claimForPayload',
  'createPayloadRecorder',
  'chooseCellDetail',
] as const;

/** The named imports a source takes from the harness module, comment-stripped. */
function harnessImports(src: string): Set<string> {
  const m = stripComments(src).match(/import\s*\{([\s\S]*?)\}\s*from\s*['"]\.\/vizgridWire\.mjs['"]/);
  if (!m) return new Set();
  return new Set(
    m[1]
      .split(',')
      .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
      .filter(Boolean),
  );
}

/**
 * The dead-import rule: a required name that appears only inside the harness import statement is a dead import,
 * and the import check above would pass on a suite that never calls the helper (as `readCellDetailChoice` would,
 * if it were required). A required name that the suite imports but never mentions after the import statement is
 * reported (a mention in a comment does not count, because the source is comment-stripped first). A name that is
 * not imported at all is not reported here: the import check above owns that, so the two rules never double-report.
 */
function unusedHarnessImports(src: string): string[] {
  const stripped = stripComments(src);
  const imported = harnessImports(src);
  const m = stripped.match(/import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/vizgridWire\.mjs['"]/);
  if (!m) return [];
  // `m.index` is optional in the type; a match always carries one, and the `?? 0` keeps the compiler satisfied.
  const after = stripped.slice((m.index ?? 0) + m[0].length);
  return REQUIRED_IMPORTS.filter((name) => imported.has(name) && !new RegExp(`\\b${name}\\b`).test(after));
}

// ── 2. every payload-backed step takes its watermark BEFORE its own mode/zoom change ───────────────────

/**
 * The watermark rule as ONE function: for every `requireStepPayload(...)` call, look at the enclosing step body (from the
 * nearest preceding `await step(`), and if that body changes the mode or the zoom before selecting the payload, a
 * `payloads.mark()` MUST appear before the first such change. A mark taken once before the dialog opens (or a mark
 * taken after the zoom) is the defect: the opening view's Auto payload and every transit payload would then be
 * eligible to answer the step.
 */
function lateMarkOffenders(src: string): string[] {
  const stripped = stripComments(src);
  const out: string[] = [];
  const callRe = /requireStepPayload\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(stripped))) {
    const stepAt = stripped.lastIndexOf('await step(', m.index);
    if (stepAt < 0) continue; // a call outside a step (the recorder probe) has no step-local mode/zoom change
    const region = stripped.slice(stepAt, m.index);
    const changeAt = region.search(/setMode\(|setZoom\(/);
    if (changeAt < 0) continue; // this step changes no mode/zoom before selecting (the negative control)
    const markAt = region.search(/=\s*payloads\.mark\(\)/);
    if (markAt < 0 || markAt > changeAt) {
      out.push(`requireStepPayload at offset ${m.index}: no payloads.mark() before the step's own mode/zoom change`);
    }
  }
  return out;
}

/** The payload-backed steps that ALSO change the mode/zoom (the population the watermark rule applies to). */
function markedSteps(src: string): number {
  const stripped = stripComments(src);
  let count = 0;
  const callRe = /requireStepPayload\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(stripped))) {
    const stepAt = stripped.lastIndexOf('await step(', m.index);
    if (stepAt < 0) continue;
    const region = stripped.slice(stepAt, m.index);
    if (region.search(/setMode\(|setZoom\(/) >= 0) count += 1;
  }
  return count;
}

// ── 3. the expected reason is DERIVED, never a hard-coded sub-pixel ────────────────────────────────────

/**
 * The derived-reason rule as ONE function: an `expect(...)` statement that POSITIVELY requires `RES_COPY.subPixelReason` is a
 * hard-coded expectation and is reported. The call is read with BALANCED parentheses (so an argument on a different
 * line is still inside the call), and only the exact ABSENCE form
 * `expect(...includes(RES_COPY.subPixelReason) === false, ...)` is exempt — a `=== false` in the MESSAGE or in
 * another operand no longer hides a positive expectation. A reason chosen by the rule
 * (`claim.reason === 'envelope' ? envelopeReason : subPixelReason`) is a DERIVATION and is not an expectation.
 */
function hardCodedSubPixelExpectations(src: string): string[] {
  const out: string[] = [];
  for (const call of expectCalls(src)) {
    if (!call.includes('RES_COPY.subPixelReason')) continue;
    if (/includes\s*\(\s*RES_COPY\.subPixelReason\s*\)\s*===\s*false/.test(call)) continue;
    out.push(call.replace(/\s+/g, ' ').trim().slice(0, 140));
  }
  return out;
}

/**
 * The harness-derived reason the suite READS AND SELECTS FROM: the expected reason copy is chosen from the
 * derived value — `X.reason === 'envelope' ? envelopeReason : subPixelReason` — not merely mentioned. A token that
 * appears in a log string, or a bare `outcome.reason`, does NOT satisfy it.
 */
function derivedReasonSource(src: string): string | null {
  const stripped = stripComments(src);
  const m = stripped.match(
    /(outcome|claim|legacy)\.reason\s*===\s*['"]envelope['"]\s*\?\s*RES_COPY\.envelopeReason\s*:\s*RES_COPY\.subPixelReason/,
  );
  return m ? m[0] : null;
}

// ── 4. the suite never reads `aria-pressed` directly ────────────────────────────────────────────────────

/** The press-flag rule as ONE function: a source that mentions `aria-pressed` reads the forced-state chip's press flag
 *  itself. The ONE reading lives in the harness (`readCellDetailChoice`), which reads the flag AND `aria-disabled`. */
const readsAriaPressedDirectly = (src: string): boolean => stripComments(src).includes('aria-pressed');

// ── 5. no step of section C is INCONCLUSIVE by construction ──────────────────────────────────────────────

/**
 * The no-verdict rule as ONE function: inside the observable-7 loop (the `for (const z of [8, ...])` over zooms), a literal
 * `throw new InconclusiveStep(...)` makes a step a NO-VERDICT BY CONSTRUCTION — the loop always reaches it, so the
 * suite can never print RESULT: PASS (exit 0). The zoom-in state at zoom <= 8 must be an ASSERTION that can
 * pass (the caption shows and no grid request is made for that zoom), never an unconditional no-verdict.
 */
function inconclusiveByConstruction(src: string): string[] {
  const stripped = stripComments(src);
  const loopAt = stripped.indexOf('for (const z of [8');
  if (loopAt < 0) return [];
  const endAt = stripped.indexOf('await closeOverlays()', loopAt);
  const region = stripped.slice(loopAt, endAt < 0 ? undefined : endAt);
  const out: string[] = [];
  const re = /throw\s+new\s+InconclusiveStep\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(region))) out.push(region.slice(m.index, m.index + 140).replace(/\s+/g, ' ').trim());
  return out;
}

/** The export rule as ONE function: the named export of a helper, in ANY of the forms the harness may legitimately
 *  use — a function declaration, an arrow/value binding (`export const NAME = ...`), a class, or an export list. */
function exportsName(src: string, name: string): boolean {
  return new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|var|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`).test(src);
}

describe('presence-paint is switched onto the 4a harness', () => {
  it('presence-paint imports every harness helper it must not re-implement', () => {
    const imported = harnessImports(read(SUITE));
    for (const name of REQUIRED_IMPORTS) {
      expect([...imported], `${name} must be imported from ${HARNESS}`).toContain(name);
    }

    // Each of them must be USED after the import, never merely imported. A dead import
    // would satisfy a plain import check while the helper was never called.
    expect(unusedHarnessImports(read(SUITE)), 'F7: every required harness helper must be used, not only imported').toEqual([]);

    // NEGATIVE CONTROL: a suite that imports a name and never uses it is REPORTED by the same rule ...
    expect(unusedHarnessImports("import { chooseCellDetail } from './vizgridWire.mjs';\nawait page.goto('/');"))
      .toEqual(['chooseCellDetail']);
    // ... a mention only in a COMMENT does not count (the source is comment-stripped first) ...
    expect(unusedHarnessImports("import { chooseCellDetail } from './vizgridWire.mjs';\n// chooseCellDetail is the one chooser"))
      .toEqual(['chooseCellDetail']);
    // ... and a real call after the import is ACCEPTED.
    expect(unusedHarnessImports("import { chooseCellDetail } from './vizgridWire.mjs';\nawait chooseCellDetail(page, 'max', zoomIn);"))
      .toEqual([]);

    // POSITIVE CONTROL: the harness EXPORTS each of them, so the import is not a name invented by the check.
    const harness = stripComments(read(HARNESS));
    for (const name of REQUIRED_IMPORTS) {
      expect(exportsName(harness, name), `${HARNESS} exports ${name}`).toBe(true);
    }

    // NEGATIVE CONTROL: every form the harness may legitimately use is ACCEPTED ...
    expect(exportsName('export async function requireStepPayload() {}', 'requireStepPayload')).toBe(true);
    expect(exportsName('export const requireStepPayload = () => {};', 'requireStepPayload')).toBe(true);
    expect(exportsName('export class requireStepPayload {}', 'requireStepPayload')).toBe(true);
    expect(exportsName('export { requireStepPayload };', 'requireStepPayload')).toBe(true);
    // ... and a name the harness does NOT export is REJECTED by the same rule.
    expect(exportsName('export const somethingElse = 1;', 'requireStepPayload')).toBe(false);

    // NEGATIVE CONTROL: a suite that imports none of them is reported by the same reading.
    expect([...harnessImports("import { chromium } from 'playwright';")]).toEqual([]);
    expect([...harnessImports("import { requireStepPayload } from './vizgridWire.mjs';")]).toEqual(['requireStepPayload']);
  });
});

describe('presence-paint takes its watermark per step, before the step own change', () => {
  it('every payload-backed step marks before its own mode/zoom change', () => {
    const src = read(SUITE);
    expect(lateMarkOffenders(src), 'D-F1: the mark must precede the step own mode/zoom change').toEqual([]);

    // POSITIVE CONTROL: the population is not empty — there ARE steps that select a payload AND change the
    // mode/zoom, so the empty offender list above is a real result and not a sweep over nothing.
    expect(markedSteps(src), 'the D-F1 rule has steps to check').toBeGreaterThan(0);

    // NEGATIVE CONTROL: a step that zooms FIRST and marks afterwards is reported by the SAME rule.
    const offender = [
      "await step('a', async () => {",
      '  await setZoom(14);',
      '  const after = payloads.mark();',
      "  const p = await requireStepPayload(payloads, 'a', after, { route: 'global', zoom: 14 });",
      '});',
    ].join('\n');
    expect(lateMarkOffenders(offender)).not.toEqual([]);

    // and the CORRECT order is clean under the same rule.
    const clean = [
      "await step('a', async () => {",
      '  const after = payloads.mark();',
      '  await setZoom(14);',
      "  const p = await requireStepPayload(payloads, 'a', after, { route: 'global', zoom: 14 });",
      '});',
    ].join('\n');
    expect(lateMarkOffenders(clean)).toEqual([]);
  });
});

describe('presence-paint derives the reason, never a hard-coded sub-pixel', () => {
  it('the expected reason comes from the harness derivation', () => {
    const src = read(SUITE);
    // the suite reads the RULE's own reason, from the harness's claim/outcome derivation.
    expect(derivedReasonSource(src), 'the derived reason is read from the harness claim/outcome').not.toBeNull();
    // and no expectation hard-codes the sub-pixel reason (a correct envelope answer would fail it).
    expect(hardCodedSubPixelExpectations(src), 'D-F2: no unconditional subPixelReason expectation').toEqual([]);

    // POSITIVE CONTROL: the suite DOES name the sub-pixel copy (in a derived mapping and/or an absence assertion),
    // so the rule above is exercised on a real mention rather than a token that never appears.
    expect(stripComments(src)).toContain('RES_COPY.subPixelReason');

    // NEGATIVE CONTROL: the earlier branch (a positive expectation of subPixelReason) is REPORTED ...
    expect(hardCodedSubPixelExpectations("expect(pdf.text.includes(RES_COPY.subPixelReason), 'the forced export carries the sub-pixel reason');")).not.toEqual([]);
    // ... including when the argument sits on a DIFFERENT LINE from `expect(` ...
    expect(hardCodedSubPixelExpectations("expect(\n  pdf.text.includes(RES_COPY.subPixelReason),\n  'the forced export carries the sub-pixel reason',\n);")).not.toEqual([]);
    // ... and when `=== false` appears only in the MESSAGE.
    expect(hardCodedSubPixelExpectations("expect(pdf.text.includes(RES_COPY.subPixelReason), 'must not be === false');")).not.toEqual([]);
    // and an ABSENCE assertion and a DERIVED mapping are NOT reported.
    expect(hardCodedSubPixelExpectations("expect(pdf.text.includes(RES_COPY.subPixelReason) === false, 'a native export states no forced reason');")).toEqual([]);
    expect(hardCodedSubPixelExpectations("const expectedReason = claim.reason === 'envelope' ? RES_COPY.envelopeReason : RES_COPY.subPixelReason;")).toEqual([]);

    // A token in a log string, or a bare reason read, is NOT the derivation and is REFUSED ...
    expect(derivedReasonSource('return `the reason is ${outcome.reason}`;')).toBeNull();
    expect(derivedReasonSource('const x = claim.reason;')).toBeNull();
    expect(derivedReasonSource('console.log(`reason ${legacy.reason}`);')).toBeNull();
    // ... while the mapping that SELECTS the copy from the derived value is ACCEPTED.
    expect(derivedReasonSource("const r = claim.reason === 'envelope' ? RES_COPY.envelopeReason : RES_COPY.subPixelReason;")).not.toBeNull();
  });
});

describe('presence-paint section C has no no-verdict step by construction', () => {
  it('no step of section C is INCONCLUSIVE by construction', () => {
    const src = read(SUITE);
    expect(inconclusiveByConstruction(src), 'F1: the ruled zoom-in state at zoom <= 8 must be an assertion that can pass').toEqual([]);

    // POSITIVE CONTROL: the observable-7 loop is present, so the empty offender list is a real sweep.
    expect(stripComments(src)).toContain('for (const z of [8');

    // NEGATIVE CONTROL: a loop that unconditionally throws for one zoom is REPORTED by the same rule ...
    const offender = [
      'for (const z of [8, 9]) {',
      "  await step('x', async () => {",
      "    if (z === 8) throw new InconclusiveStep('the map draws no cells');",
      '  });',
      '}',
      'await closeOverlays();',
    ].join('\n');
    expect(inconclusiveByConstruction(offender)).not.toEqual([]);

    // ... and the fixed shape (the zoom-in state as a PASSING assertion) is clean.
    const clean = [
      'for (const z of [8, 9]) {',
      "  await step('x', async () => {",
      '    if (z <= 8) { const c = await readZoomInState(); expect(c != null, "x"); return "zoom-in"; }',
      '  });',
      '}',
      'await closeOverlays();',
    ].join('\n');
    expect(inconclusiveByConstruction(clean)).toEqual([]);
  });
});

describe('presence-paint reads the mode only through the harness', () => {
  it('presence-paint never reads aria-pressed directly', () => {
    expect(readsAriaPressedDirectly(read(SUITE)), 'D-F4: the forced chip is read by readCellDetailChoice').toBe(false);

    // POSITIVE CONTROL: the ONE reading DOES read the flag, in the harness, so the rule is not a sweep for a token
    // that no file carries.
    expect(readsAriaPressedDirectly(read(HARNESS)), `${HARNESS} is the ONE aria-pressed reading`).toBe(true);

    // NEGATIVE CONTROL: the earlier reading is REPORTED by the same rule.
    expect(readsAriaPressedDirectly("const m = (await chip.getAttribute('aria-pressed')) === 'true' ? 'max' : 'auto';")).toBe(true);
    // and a source that reads only the harness result is clean.
    expect(readsAriaPressedDirectly('const m = await readCellDetailChoice(page);')).toBe(false);
  });
});
