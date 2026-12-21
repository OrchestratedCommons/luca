// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { defaultEfRange, efWindow } from './efLookback';

const POOL = Array.from({ length: 25 }, (_, i) => 2001 + i);

describe('efLookback', () => {
  it('efWindow is [year - windowYears + 1, year], from the given window length', () => {
    expect(efWindow(2025, 20)).toEqual([2006, 2025]);
    expect(efWindow(2025, 5)).toEqual([2021, 2025]);
  });

  it('defaultEfRange is the window clipped to the pool', () => {
    expect(defaultEfRange(2025, 20, POOL)).toEqual(POOL.slice(5));
    expect(defaultEfRange(2010, 20, POOL)).toEqual(POOL.slice(0, 10)); // clipped at the pool start (2001)
    expect(defaultEfRange(2030, 20, POOL)).toEqual(POOL.filter((y) => y >= 2011)); // clipped at the pool end
    expect(defaultEfRange(2025, 20, [])).toEqual([]);
  });
});
