// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { efYearColor } from './efPalette';

describe('efPalette latest anchor', () => {
  it('window ends are the plasma ends; absolute ignores the window', () => {
    expect(efYearColor(2006, 'latest', 2025, 20)).toBe('#0d0887');
    expect(efYearColor(2025, 'latest', 2025, 20)).toBe('#f0f921');
    expect(efYearColor(2015, 'latest', 2025, 20)).not.toBe(efYearColor(2015));
    expect(efYearColor(2025, 'absolute', 2025, 20)).toBe('#fdae32');
  });
});
