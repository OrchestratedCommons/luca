// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { DRIVER_KEYS } from './drivers';

describe('DRIVER_KEYS', () => {
  it('has the expected order of drivers', () => {
    expect(DRIVER_KEYS).toEqual([
      "perm_agric", "hard_commod", "shift_cult", "logging",
      "wildfire", "settle_infra", "other_nat"
    ]);
  });
});
