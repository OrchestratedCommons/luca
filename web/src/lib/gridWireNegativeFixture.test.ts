// SPDX-License-Identifier: Apache-2.0
//
// A compile-time negative fixture for the grid wire types.
//
// Parsing results.ts as text and asserting a field token reads `number` cannot prove a
// compile rejection, so this test spawns the real TypeScript compiler against the negative
// fixture's own tsconfig (strict-null pinned) and asserts:
//   (a) the negative fixture (`state:'within'` with null aggregation fields) does not
//       compile (non-zero exit), and the reported error names the agg fields (the right
//       failure, not a syntax slip); and
//   (b) the positive control (`state:'within'` with number aggs, and a `computing`
//       payload) does compile under the same pinned settings (exit 0), proving the
//       harness is not one that rejects everything.
//
// Type properties are proven by the compiler, never by reading the type file as text.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = process.cwd();
const TS_BIN = resolve(WEB_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const NEGATIVE_DIR = resolve(WEB_ROOT, 'test', 'gridWireNegative');

function compile(project: string): { status: number; output: string } {
  try {
    const stdout = execFileSync(process.execPath, [TS_BIN, '-p', project, '--pretty', 'false'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, output: stdout };
  } catch (err) {
    const e = err as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
    const stdout = typeof e.stdout === 'string' ? e.stdout : String(e.stdout ?? '');
    const stderr = typeof e.stderr === 'string' ? e.stderr : String(e.stderr ?? '');
    return { status: e.status ?? 1, output: `${stdout}\n${stderr}` };
  }
}

describe('the compile-time negative fixture proves a COMPILE rejection', () => {
  // tsc -p startup dominates these tests (~5.4s standalone, more under full-suite
  // contention). The vitest default 5s timeout is too tight for a real compiler
  // invocation; 120s leaves room without masking an actual compiler hang.
  const COMPILE_TIMEOUT_MS = 120_000;

  it('RED (compile) — within-with-null-aggs MUST FAIL tsc with strict-null pinned in its own tsconfig', () => {
    const r = compile(resolve(NEGATIVE_DIR, 'tsconfig.json'));
    // If the type were the loose `requested_agg: number | null` shape, the object would
    // compile. It must not.
    expect(r.status).not.toBe(0);
    // Assert on the elaboration line, the part the compiler emits because of
    // the defect rather than as an echo of the input. One invalid property per
    // fixture means each emits its own independent TS2322 whose elaboration names
    // its own single agg field; tsc first-error behaviour cannot mask the second.
    expect(r.output).toMatch(/Types of property 'requested_agg' are incompatible/);
    expect(r.output).toMatch(/Types of property 'served_agg' are incompatible/);
  }, COMPILE_TIMEOUT_MS);

  it('positive control — within-with-number-aggs and computing MUST PASS under the same pinned settings', () => {
    const r = compile(resolve(NEGATIVE_DIR, 'tsconfig.positive.json'));
    expect(r.status).toBe(0);
    expect(r.output).toBe('');
  }, COMPILE_TIMEOUT_MS);
});
