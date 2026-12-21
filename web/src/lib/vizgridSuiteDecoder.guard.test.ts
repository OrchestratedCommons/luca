// SPDX-License-Identifier: Apache-2.0
//
// The suites' denominator is the page's own payload, decoded by the one decoder.
//
// The served page reads the global grid as a base64 -> zstd -> u16 wire, and the repository has exactly one decoder
// for it (`web/src/lib/vizgridWire.ts`). A suite that unpacked the bits itself would be a duplicate oracle: it would
// never visibly disagree with the product until the wire changed, and then it would disagree in the direction that
// hides the defect. This test is the mechanical guard: no file under `tests/e2e/` may contain decode logic, and the
// one loader must take its decode from the product source rather than a copy.
//
// The two served-build suites are not required to import the shared harness here, so this guard asserts the
// invariant that must hold on every tree: the decode logic lives only in the shared loader, and the loader loads the
// product's own decoder. `vizgridSuiteHarness.guard.test.ts` asserts that no e2e file keeps its own copy of a
// harness helper.
//
// Positive and negative controls live in the same invocation, over the same population, so a broken sweep cannot
// pass vacuously. The controls are synthetic offenders run through the same `stripComments` and the same rule list
// the sweep uses. REPO_ROOT is resolved from this file's own location, not from `process.cwd()`.

import { listRepoFiles } from '../test/repoFiles';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** `web/src/lib` -> the repository root, from the test file's own location (never `process.cwd()`). */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const LOADER = 'tests/e2e/vizgridWire.mjs';

const read = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf-8');

/** Every file under tests/e2e (the population the census sweeps). */
function e2eFiles(): string[] {
  return listRepoFiles(REPO_ROOT, 'tests/e2e').filter((f) => f.endsWith('.mjs'));
}

// Comments are stripped first: a suite may name the decoder in prose (and the loader does, at length) without
// containing decode logic; what is forbidden is the call, the import and the unpacking.
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

/**
 * The offender rules as one list, so the sweep and its synthetic controls read the same rules. `label` is the
 * report text; the loader is the one file the decode rules exempt (it is the decoder's loader by construction).
 */
const OFFENDER_RULES: ReadonlyArray<{ label: string; re: RegExp; loaderExempt: boolean }> = [
  { label: 'fzstd', re: /\bfzstd\b/, loaderExempt: false },
  { label: 'local decode call', re: /\bdecodeChunk\s*\(|\bdecodeWireWords\s*\(/, loaderExempt: true },
  { label: 'base64 unpacking', re: /Buffer\.from\([^)]*'base64'\)/, loaderExempt: true },
  { label: 'u16 unpacking', re: /Uint16Array/, loaderExempt: true },
];

/** The offenders a file's SOURCE reports under the rules above, with the loader exemption applied. */
function offendersIn(src: string, file: string): string[] {
  const stripped = stripComments(src);
  const out: string[] = [];
  for (const { label, re, loaderExempt } of OFFENDER_RULES) {
    if (loaderExempt && file === LOADER) continue;
    if (re.test(stripped)) out.push(`${file}: ${label}`);
  }
  return out;
}

/**
 * True when a loader's comment-stripped source imports its decoder from the product source. `bundleWebModules`
 * builds that path with `src('vizgridWire.ts')` (a `path.join` argument), so the path lives in code; the literal
 * `web/src/lib/vizgridWire.ts` in the header is prose and proves nothing. The check runs on the stripped source,
 * so a loader that bundled a copied decoder but kept the product path in a comment cannot pass it.
 */
const loadsProductDecoder = (src: string): boolean => /\bsrc\(\s*['"]vizgridWire\.ts['"]\s*\)/.test(stripComments(src));

describe('the e2e suites decode through the one decoder', () => {
  it('the decode logic lives only in the shared loader, and no e2e file unpacks the wire', () => {
    // The population sweep.
    const offenders: string[] = [];
    for (const file of e2eFiles()) offenders.push(...offendersIn(read(file), file));
    expect(offenders, `decode logic must live only in ${LOADER}`).toEqual([]);

    // Positive control, same population and the same comment-stripped reading: the loader's own source does contain
    // the decode call, so the sweep's rule is not "nothing ever matches".
    expect(stripComments(read(LOADER))).toMatch(/\bdecodeChunk\s*\(/);

    // The loader itself: it loads the product source (never a copy) and exports the one decoder's call. The check
    // runs on the comment-stripped code, because the product path also appears in the header's prose.
    const loader = read(LOADER);
    expect(
      loadsProductDecoder(loader),
      `${LOADER} bundles the PRODUCT decoder (src('vizgridWire.ts')), not a copy`,
    ).toBe(true);
    expect(stripComments(loader)).toContain('decodeChunk');

    // Negative control: a loader that bundles a copied decoder and keeps the product path only in its header
    // comment must fail the check.
    const copiedDecoderLoader = [
      '// this loader used to take web/src/lib/vizgridWire.ts from the product',
      "const copy = await import('./vizgridWire.copy.mjs');",
      'export const decodeChunk = copy.decodeChunk;',
    ].join('\n');
    expect(copiedDecoderLoader, 'the wrong variant names the product path, but only in prose').toContain(
      'web/src/lib/vizgridWire.ts',
    );
    expect(loadsProductDecoder(copiedDecoderLoader), 'a comment naming the product path is not a load').toBe(false);

    // ── Synthetic offender: a non-loader file that unpacks the wire must be reported by the same rules. ─────
    const synthetic = [
      "const raw = Buffer.from(b64, 'base64');",
      'const words = new Uint16Array(raw.buffer);',
      'const ch = decodeChunk(words);',
      '// decodeChunk( is NAMED here in prose and must not count (comments are stripped first)',
      '/* fzstd is named here in prose too, and must not count */',
    ].join('\n');
    expect(offendersIn(synthetic, 'tests/e2e/synthetic-offender.mjs')).toEqual([
      'tests/e2e/synthetic-offender.mjs: local decode call',
      'tests/e2e/synthetic-offender.mjs: base64 unpacking',
      'tests/e2e/synthetic-offender.mjs: u16 unpacking',
    ]);
    // and the same synthetic source is exempt in the loader (the one file the decode rules spare).
    expect(offendersIn(synthetic, LOADER)).toEqual([]);

    // NEGATIVE CONTROL, the same function on a clean source: no offender is invented.
    expect(offendersIn('const one = 1;\n// a comment about fzstd and Uint16Array\n', 'tests/e2e/clean.mjs')).toEqual([]);
    // and the fzstd rule fires on a real import (so the fzstd arm is exercised, not vacuous).
    expect(offendersIn("import { decompress } from 'fzstd';", 'tests/e2e/imports-fzstd.mjs')).toEqual([
      'tests/e2e/imports-fzstd.mjs: fzstd',
    ]);
  }, 30000);
});
