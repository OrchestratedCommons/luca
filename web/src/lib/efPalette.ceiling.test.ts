// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { EF_PALETTE_LAST, EfPaletteCeilingError, efAssertCeiling, efYearColor } from './efPalette';

describe('efPalette ceiling', () => {
  it('A covers every served meta year; a year past A throws the named error', () => {
    expect(() => efAssertCeiling([2001, 2025, EF_PALETTE_LAST])).not.toThrow();
    expect(() => efYearColor(2031)).toThrow(EfPaletteCeilingError);
    expect(() => efAssertCeiling([2001, 2031])).toThrow(EfPaletteCeilingError);
  });
  // The meta-refusal -> EXISTING unavailable state is EfTab.tsx:140 (`mapActionProps` offers no Map when
  // `efLookbackMeta` is null); wiring the refusal into it is outside this test's scope.
});
