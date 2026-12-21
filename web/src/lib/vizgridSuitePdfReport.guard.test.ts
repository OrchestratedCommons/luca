// SPDX-License-Identifier: Apache-2.0
//
// The pdf-report-layout suite's own contract with the shared harness (`tests/e2e/vizgridWire.mjs`).
//
// Why a separate test, and why it is a source census. The two served-build suites each grew their
// own copies of three things and then disagreed:
//   * the step's payload was selected by the factor the rule expected, so a product regression
//     became a timeout and a silent INCONCLUSIVE instead of the named FAILURE;
//   * the expected forced reason was hard-coded `subPixelReason`, so a correct `envelope` reason
//     failed;
//   * the cell-detail mode was read from `aria-pressed` alone, so a forced chip (Max chosen, the
//     screen forcing Auto) read as 'auto' and the chooser clicked a control the product makes a
//     no-op (a 30 s timeout).
// The shared harness holds all three, each proved with its own positive and negative control
// (`web/src/lib/vizgridSuiteHarness.guard.test.ts`). This test checks that the suite takes them from
// there: the suite's obligations are properties of its source (which names it imports, which reads
// it performs, how it states the reason), and a served-build run cannot show that a hard-coded
// reason is absent, only that the branch this build happened to take passed. So this test sweeps
// the suite's source, and every rule carries a synthetic offender run through the same rule
// function: a rule whose only witness is the passing case has never been shown able to fail.
//
// REPO_ROOT is resolved from this file's own location, never from `process.cwd()`. The harness
// guard's own census holds the "no e2e file defines a harness helper" half; this test adds the one
// name that census does not cover (`preconditionNotProducedMessage`).

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** `web/src/lib` -> the repository root, from the test file's own location. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SUITE = 'tests/e2e/pdf-report-layout.e2e.mjs';
const HARNESS = 'tests/e2e/vizgridWire.mjs';

const read = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf-8');

/** Comments are stripped first: the suite names `aria-pressed`, `sub_pixel` and the harness helpers in prose (and
 *  must be free to), while the code may not read the attribute or state the reason as a literal. The reading is the
 *  same one the harness guard's census uses, so the two cannot disagree about what counts as code. */
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

/**
 * The names the suite must take from the shared harness: one list, so the sweep and its synthetic control read
 * the same requirement:
 *   * `createPayloadRecorder` / `requireStepPayload`: the payload is selected by the step's watermark + zoom + route,
 *     never by the answer the rule expects;
 *   * `expectedStepOutcome` / `preconditionNotProducedMessage`: the served factor, the merged/native state, the
 *     label kind and the reason come from the rule, and an envelope outcome at a native step prints the
 *     PRECONDITION-NOT-PRODUCED line instead of passing;
 *   * `cellDetailChip` / `readCellDetailChoice` / `chooseCellDetail`: the one chip locator, the forced chip reads as
 *     the Max choice, and Auto is never chosen by clicking an `aria-disabled` control.
 */
const REQUIRED_HARNESS_IMPORTS = [
  'createPayloadRecorder',
  'requireStepPayload',
  'expectedStepOutcome',
  'preconditionNotProducedMessage',
  'cellDetailChip',
  'readCellDetailChoice',
  'chooseCellDetail',
] as const;

/** The names a source imports from the shared harness (the `from './vizgridWire.mjs'` clause), in code. */
function harnessImportsIn(src: string): string[] {
  const clause = stripComments(src).match(/import\s*\{([^}]*)\}\s*from\s*['"]\.\/vizgridWire\.mjs['"]/);
  if (!clause) return [];
  return clause[1]
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);
}

/** The harness names the source does not import: its obligation gap, empty on a compliant suite. */
function missingHarnessImports(src: string): string[] {
  const got = new Set(harnessImportsIn(src));
  return REQUIRED_HARNESS_IMPORTS.filter((n) => !got.has(n));
}

/** Offenders: a direct `aria-pressed` read in code. A comment naming the attribute is not a read. */
function ariaPressedOffenders(src: string): string[] {
  return /\baria-pressed\b/.test(stripComments(src)) ? ['a direct aria-pressed read'] : [];
}

/**
 * The argument text of every `expect(` call, with balanced parentheses and string literals skipped, so a
 * multi-line call is read whole and a parenthesis inside a message string cannot truncate it (a single-line regex
 * would let a reformatted offender through).
 */
function expectArgs(src: string): string[] {
  const out: string[] = [];
  const re = /\bexpect\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < src.length && depth > 0) {
      const c = src[i];
      if (c === '"' || c === "'" || c === '`') {
        const quote = c;
        i += 1;
        while (i < src.length && src[i] !== quote) {
          if (src[i] === '\\') i += 1;
          i += 1;
        }
        i += 1;
        continue;
      }
      if (c === '(') depth += 1;
      else if (c === ')') depth -= 1;
      i += 1;
    }
    out.push(src.slice(start, i - 1));
  }
  return out;
}

/**
 * Offenders: an `expect(...)` that names a forced-reason copy directly, the defect where `merged` alone
 * selected `subPixelReason` and a correct `envelope` reason failed. The compliant suite builds its reason map
 * outside any `expect(` and asserts a local looked up by the harness's own `outcome.reason`.
 */
function hardCodedReasonOffenders(src: string): string[] {
  return expectArgs(stripComments(src))
    .filter((arg) => /\.(subPixelReason|envelopeReason)\b/.test(arg))
    .map((arg) => `a hard-coded forced reason inside expect(${arg.replace(/\s+/g, ' ').trim().slice(0, 90)})`);
}

/** True when the suite looks its forced-reason copy up by the reason the rule named (`REASON_COPY[<x>.reason]`). */
function looksReasonUpByRule(src: string): boolean {
  return /REASON_COPY\s*\[[^\]]*\.reason\s*\]/.test(stripComments(src));
}

/** True when the suite routes the harness's no-verdict outcome through the named INCONCLUSIVE line. */
function routesPreconditionByHarness(src: string): boolean {
  const stripped = stripComments(src);
  return (
    /precondition-not-produced/.test(stripped) &&
    /preconditionNotProducedMessage\s*\(/.test(stripped) &&
    /new\s+InconclusiveStep\s*\(/.test(stripped)
  );
}

/** Offenders: a local definition of a harness helper the suite must import (the harness guard's census holds the other six). */
function localDefinitionOffenders(src: string, names: readonly string[]): string[] {
  const stripped = stripComments(src);
  const out: string[] = [];
  for (const name of names) {
    const re = new RegExp(`\\b(?:async\\s+)?function\\s+${name}\\b|\\b(?:const|let|var)\\s+${name}\\s*=`);
    if (re.test(stripped)) out.push(`${name} is defined locally`);
  }
  return out;
}

/** The suite source, read once. */
const SUITE_SRC = read(SUITE);

describe('the pdf-report-layout suite takes its step helpers from the shared harness', () => {
  it('the suite imports the payload selector, the outcome derivation and the cell-detail choice from ./vizgridWire.mjs', () => {
    expect(missingHarnessImports(SUITE_SRC), `${SUITE} must import these from ${HARNESS}`).toEqual([]);
    // the route is what the step asked for, so the suite must name it at each call site.
    expect(stripComments(SUITE_SRC)).toMatch(/requireStepPayload\s*\(/);
    expect(stripComments(SUITE_SRC)).toMatch(/route\s*:/);

    // POSITIVE CONTROL: the harness does export every required name, so the requirement is not a list of names that
    // no module has. `export function name` / `export async function name` / `export const name =`.
    const harness = stripComments(read(HARNESS));
    const missingFromHarness = REQUIRED_HARNESS_IMPORTS.filter(
      (n) => !new RegExp(`export\\s+(?:async\\s+)?function\\s+${n}\\b|export\\s+const\\s+${n}\\s*=`).test(harness),
    );
    expect(missingFromHarness, `${HARNESS} must export every name the suite imports`).toEqual([]);

    // SYNTHETIC OFFENDER: a suite that keeps its own copy and imports nothing is reported by the same rule.
    const ownCopy = [
      "import { createPayloadRecorder } from './vizgridWire.mjs';",
      'async function readCellDetailChoice(page) { return null; }',
      'const chooseCellDetail = async () => {};',
    ].join('\n');
    expect(missingHarnessImports(ownCopy)).toEqual([
      'requireStepPayload',
      'expectedStepOutcome',
      'preconditionNotProducedMessage',
      'cellDetailChip',
      'readCellDetailChoice',
      'chooseCellDetail',
    ]);

    // the one harness helper the harness guard's census does not sweep must not be re-defined here either.
    expect(localDefinitionOffenders(SUITE_SRC, ['preconditionNotProducedMessage'])).toEqual([]);
    expect(localDefinitionOffenders('const preconditionNotProducedMessage = () => "";', ['preconditionNotProducedMessage'])).toEqual([
      'preconditionNotProducedMessage is defined locally',
    ]);
    // NEGATIVE CONTROL: a file that only CALLS a helper is clean.
    expect(localDefinitionOffenders('await requireStepPayload(payloads, STEP, after, { route });', ['preconditionNotProducedMessage'])).toEqual([]);
  });

  it('the suite never reads aria-pressed directly: the choice comes from readCellDetailChoice', () => {
    expect(ariaPressedOffenders(SUITE_SRC), `${SUITE} must read the choice through readCellDetailChoice`).toEqual([]);
    expect(stripComments(SUITE_SRC)).toMatch(/readCellDetailChoice\s*\(/);
    expect(stripComments(SUITE_SRC)).toMatch(/chooseCellDetail\s*\(/);

    // POSITIVE CONTROL: the harness does read the attribute (it is the one place that may), so the sweep's rule is
    // not "nothing ever matches".
    expect(ariaPressedOffenders(read(HARNESS))).not.toEqual([]);

    // SYNTHETIC OFFENDER: a local aria-pressed read is reported by the same rule.
    expect(
      ariaPressedOffenders(
        "const cellDetailChip = () => page.locator('button[aria-pressed][aria-label^=\"Cell detail\"]').last();\n" +
          "async function readMode() { return (await cellDetailChip().getAttribute('aria-pressed')) === 'true' ? 'max' : 'auto'; }",
      ),
    ).toEqual(['a direct aria-pressed read']);

    // NEGATIVE CONTROL: naming the attribute in prose only is clean (comments are stripped first), and so is the
    // harness-driven reading.
    expect(ariaPressedOffenders('// a forced chip is aria-pressed=false while the choice is Max\nawait readCellDetailChoice(page);')).toEqual([]);
    expect(ariaPressedOffenders('await chooseCellDetail(page, "max");')).toEqual([]);
  });

  it('the suite states the forced reason the RULE names, never a hard-coded sub_pixel', () => {
    expect(hardCodedReasonOffenders(SUITE_SRC), `${SUITE} must not assert a fixed reason copy`).toEqual([]);
    expect(looksReasonUpByRule(SUITE_SRC), `${SUITE} must look the reason copy up by the harness's outcome.reason`).toBe(true);

    // SYNTHETIC OFFENDER: `merged` alone selected the sub_pixel copy, so a
    // correct envelope reason failed. Reported by the same rule.
    const wrongVariant = [
      'const legacy13 = await legacyClaimFor({ servedAgg, nativeAgg: maxAgg, zoom: 13 });',
      "if (legacy13.merged) expect(out.text.includes(RES_COPY.subPixelReason), 'the forced line carries the sub-pixel reason');",
    ].join('\n');
    expect(hardCodedReasonOffenders(wrongVariant)).toEqual([
      "a hard-coded forced reason inside expect(out.text.includes(RES_COPY.subPixelReason), 'the forced line carries the sub-pixel reason')",
    ]);
    expect(looksReasonUpByRule(wrongVariant), 'the wrong variant never looks the reason up').toBe(false);

    // the same offender reformatted over several lines is still reported: the balanced-paren reading does not let a
    // line break hide it.
    const multilineOffender = 'expect(\n  out.text.includes(RES_COPY.envelopeReason),\n  "a reason",\n);';
    expect(hardCodedReasonOffenders(multilineOffender)).toEqual([
      'a hard-coded forced reason inside expect(out.text.includes(RES_COPY.envelopeReason), "a reason",)',
    ]);

    // NEGATIVE CONTROL: the compliant form (a local looked up by the rule's reason) is clean, and the reason MAP's
    // own construction is not an expectation.
    const compliant = [
      'const REASON_COPY = { sub_pixel: RES_COPY.subPixelReason, envelope: RES_COPY.envelopeReason };',
      'const expectedReason = REASON_COPY[outcome.reason];',
      "expect(text.includes(expectedReason), 'the forced line must carry the rule's reason');",
      "expect(Object.values(REASON_COPY).every((c) => !text.includes(c)), 'a native export states no forced reason');",
    ].join('\n');
    expect(hardCodedReasonOffenders(compliant)).toEqual([]);
    expect(looksReasonUpByRule(compliant)).toBe(true);
  });

  it('the suite sends an envelope outcome at a native step to the named PRECONDITION-NOT-PRODUCED, never a PASS', () => {
    expect(
      routesPreconditionByHarness(SUITE_SRC),
      `${SUITE} must route the harness's precondition-not-produced outcome through the named INCONCLUSIVE`,
    ).toBe(true);

    // SYNTHETIC OFFENDER: a branch with no such route: an envelope reason simply fails the assertion, and
    // the envelope case is never reachable as a named no-verdict. Reported by the same rule.
    const wrongVariant = [
      'const outcome = await expectedStepOutcome({ payload, zoom: 13, mode: "max", devicePixelRatio: DPR, tierFactors: TIER_FACTORS, nativeAgg: maxAgg });',
      "expect(outcome.reason === 'sub_pixel', 'the forced reason is sub_pixel');",
    ].join('\n');
    expect(routesPreconditionByHarness(wrongVariant)).toBe(false);

    // NEGATIVE CONTROL: naming the outcome but never routing it is still a gap (the state must be checked).
    expect(
      routesPreconditionByHarness(
        'const outcome = await expectedStepOutcome({ payload, zoom });\nconst line = preconditionNotProducedMessage(STEP, outcome);',
      ),
    ).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The suite declares what its step templates read.
//
// An import of `foldSurfaceHistory` plus a reference to `folded.answer` in a template without ever
// declaring `folded` would throw a ReferenceError on every run, and the import would be dead.
// `node --check` cannot see it (the syntax is valid); these two static rules can, and each has a
// synthetic offender so the rule is shown able to fail.

/**
 * A string-aware comment stripper. The file's own `stripComments` is line-regex based and the suite's tile routes
 * (`'**\/api\/basemap\/**\/tiles\/**'`) contain a `/**` sequence, so a block comment opened inside a string swallowed
 * the code below it. This walks strings first, then `//` and `/* *\/` comments, so a name's real code usage survives.
 * Template literals are kept verbatim: the bindings this rule checks live inside `${...}`, which blanking a template
 * would erase.
 */
function stripStringsAndComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '`') {
      const start = i;
      i += 1;
      while (i < src.length && src[i] !== '`') {
        if (src[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
      out += src.slice(start, i);
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      i += 1;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
      out += ' ';
      continue;
    }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Harness names imported but never referenced in the body: an unused import. */
function unusedHarnessImports(src: string): string[] {
  const stripped = stripStringsAndComments(src);
  // The module path is a string, so the string-aware stripper has already blanked it: drop the import clause's names.
  const body = stripped.replace(/import\s*\{[^}]*\}/, ' ');
  return harnessImportsIn(src).filter((n) => !new RegExp(`\\b${n}\\b`).test(body));
}

/** `<name>.answer` / `<name>.histories` bindings referenced in templates but never declared. */
function undeclaredFoldBindings(src: string): string[] {
  const stripped = stripStringsAndComments(src);
  const referenced = new Set<string>();
  for (const m of stripped.matchAll(/\b([A-Za-z_$][\w$]*)\s*\.\s*(?:answer|histories)\b/g)) referenced.add(m[1]);
  return [...referenced].filter((name) => !new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`).test(stripped));
}

describe('the suite declares every binding its step templates read', () => {
  it('no harness import is dead and every fold binding a template reads is declared', () => {
    expect(unusedHarnessImports(SUITE_SRC), `${SUITE} must not import an unused harness helper (F1)`).toEqual([]);
    expect(undeclaredFoldBindings(SUITE_SRC), `${SUITE} must declare every fold binding its templates read (F1)`).toEqual([]);

    // SYNTHETIC OFFENDER: `folded.answer` in a template with no declaration.
    expect(undeclaredFoldBindings('const derived = `folded answer ${folded.answer}`;\n')).toEqual(['folded']);
    expect(unusedHarnessImports("import { foldSurfaceHistory } from './vizgridWire.mjs';\nconst x = 1;\n")).toEqual(['foldSurfaceHistory']);

    // POSITIVE CONTROL: the harness really exports the fold, so the import is not dead by design.
    expect(stripComments(read(HARNESS))).toMatch(/export\s+async\s+function\s+foldSurfaceHistory\b/);
    // NEGATIVE CONTROL: an import that is used is not reported.
    expect(unusedHarnessImports("import { foldSurfaceHistory } from './vizgridWire.mjs';\nawait foldSurfaceHistory({});\n")).toEqual([]);
    expect(undeclaredFoldBindings('const folded = await foldSurfaceHistory({});\nconst derived = `${folded.answer}`;\n')).toEqual([]);
  });
});
