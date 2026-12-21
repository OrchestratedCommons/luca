// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import {
  completenessPercent,
  hasTrustworthyCounts,
  isListIncomplete,
  listCompletenessDisplay,
} from './completeness';

describe('completeness helper', () => {
  it('is fail-closed on status', () => {
    expect(isListIncomplete({ status: 'COMPLETE' })).toBe(false);
    expect(isListIncomplete({ status: 'INCOMPLETE' })).toBe(true);
    expect(isListIncomplete({ status: undefined })).toBe(true);
    expect(isListIncomplete({ status: null })).toBe(true);
  });

  it('recognizes trustworthy-count cases', () => {
    expect(hasTrustworthyCounts({ status: 'COMPLETE', computed: 5, total: 5 })).toBe(true);
    expect(hasTrustworthyCounts({ status: 'INCOMPLETE', computed: 3, total: 5 })).toBe(true);
    expect(hasTrustworthyCounts({ status: 'INCOMPLETE', computed: 0, total: 5 })).toBe(true);

    expect(hasTrustworthyCounts({ status: 'INCOMPLETE', computed: 5, total: 5 })).toBe(false);
    expect(hasTrustworthyCounts({ status: 'INCOMPLETE', computed: undefined, total: 5 })).toBe(false);
    expect(hasTrustworthyCounts({ status: 'INCOMPLETE', computed: 1, total: 0 })).toBe(false);
    expect(hasTrustworthyCounts({ status: 'INCOMPLETE', computed: -1, total: 5 })).toBe(false);
  });

  it('computes percent with status-gated clamp', () => {
    expect(completenessPercent({ status: 'INCOMPLETE', computed: 999, total: 1000 })).toBe(99);
    expect(completenessPercent({ status: 'COMPLETE', computed: 5, total: 5 })).toBe(100);
    expect(completenessPercent({ status: 'INCOMPLETE', computed: 5, total: 5 })).toBeNull();
  });

  it('returns countless display form when counts are absent or contradictory', () => {
    expect(listCompletenessDisplay({ status: 'INCOMPLETE', computed: 3, total: 5 })).toEqual({
      incomplete: true,
      computed: 3,
      total: 5,
      percent: 60,
    });

    expect(listCompletenessDisplay({ status: 'INCOMPLETE', computed: undefined, total: undefined })).toEqual({
      incomplete: true,
    });
    expect(listCompletenessDisplay({ status: 'INCOMPLETE', computed: 5, total: 5 })).toEqual({
      incomplete: true,
    });
  });
});
