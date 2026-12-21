// SPDX-License-Identifier: Apache-2.0

// The factor-1 paint branch, as a unit case.
//
// The browser lane proves the PICTURE (one colour, full cell, identical with "Show density" on and off). This unit
// case proves the MECHANISM the picture cannot see on its own: the factor-1 branch never calls `coarseCellPaint`
// and never reads the band or the coverage, so density treatment cannot reach native cells even by a path the
// picture would not exercise (a share the probe did not sample, a future caller of the same branch).
//
// It is a SOURCE arm, the idiom this repo already uses for exactly this shape (`presenceFloorExcised.guard.test.ts`
// reads source to pin an absence): an absence of a call has no runtime view. It carries a POSITIVE CONTROL and a
// MUTATION CONTROL in the same invocation, so a broken extractor cannot pass it vacuously.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(resolve(process.cwd(), 'src/components/MapLayers.tsx'), 'utf-8');

/**
 * The assertion the arm makes about the native branch: a named predicate so a mutation control can feed it.
 */
function nativeArmIsClean(native: string): boolean {
  return (
    native.includes('nativeRgba') &&
    !native.includes('coarseCellPaint') &&
    !native.includes('coverage') &&
    !native.includes('showDensity') &&
    !native.includes('band')
  );
}

interface Branches {
  native: string;
  coarse: string;
}

/**
 * Extract the two paint branches of the cell loop: the `factor === 1` arm (up to its `} else {`) and the coarse arm
 * (up to the per-operation loop that consumes `coarseCellPaint`'s output).
 */
function extractBranches(src: string): Branches {
  const nativeStart = src.indexOf('if (factor === 1) {');
  expect(nativeStart, 'the factor-1 paint branch must exist in MapLayers.tsx').toBeGreaterThanOrEqual(0);
  const elseAt = src.indexOf('} else {', nativeStart);
  expect(elseAt, 'the factor-1 branch must be followed by the coarse branch').toBeGreaterThan(nativeStart);
  const opsAt = src.indexOf('for (const op of ops) {', elseAt);
  expect(opsAt, 'the coarse branch must consume coarseCellPaint output').toBeGreaterThan(elseAt);
  return { native: src.slice(nativeStart, elseAt), coarse: src.slice(elseAt, opsAt) };
}

describe('the factor-1 branch never calls coarseCellPaint and never reads band or coverage', () => {
  it('the native arm reads only the texel; the coarse arm is the only density consumer', () => {
    const { native, coarse } = extractBranches(SOURCE);

    // (a) The native arm: the texel IS the paint. No coarse painter, no band, no coverage, no density flag.
    expect(native).toContain('nativeRgba');
    expect(native).not.toContain('coarseCellPaint');
    expect(native).not.toContain('coverage');
    expect(native).not.toContain('showDensity');
    expect(native).not.toContain('band');

    // (b) POSITIVE CONTROL, same invocation: the coarse arm DOES call the painter and DOES read the density flag,
    // so the zeroes above are absences of a real consumer rather than of a name nothing uses.
    expect(coarse).toContain('coarseCellPaint');
    expect(coarse).toContain('showDensity');
  });

  it('MUTATION CONTROL: the same predicate over the COARSE text goes RED', () => {
    // Feed the predicate the coarse branch's own text as if it were the native arm: it must refuse it. This proves
    // the assertion discriminates rather than passing on any text (e.g. on a broken extractor returning one slice
    // twice), and the positive control above proves the real native arm passes it.
    const { native, coarse } = extractBranches(SOURCE);
    expect(nativeArmIsClean(native), 'the real native arm passes').toBe(true);
    expect(nativeArmIsClean(coarse), 'the coarse arm FAILS the same predicate').toBe(false);
  });
});
