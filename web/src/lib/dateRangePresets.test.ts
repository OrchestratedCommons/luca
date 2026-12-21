// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import type { AlertsWindowMeta } from '../types/results';
import { getPostTclRange, getYtdRange } from './dateRangePresets';

const mkWindow = (overrides: Partial<AlertsWindowMeta> = {}): AlertsWindowMeta => ({
  start_date: '2026-01-01',
  start_mode: 'auto',
  end_date: '2026-06-30',
  end_mode: 'auto',
  floor: '2026-01-01',
  stamp: '2026-06-30',
  ...overrides,
});

describe('dateRangePresets', () => {
  it('Post-TCL and YTD are inclusive [start,end] and both end at stamp', () => {
    const window = mkWindow({ floor: '2026-01-01', stamp: '2026-06-30' });
    const now = new Date('2026-03-15T00:00:00Z');

    expect(getPostTclRange(window)).toEqual({ start: '2026-01-01', end: '2026-06-30' });
    expect(getYtdRange(window, now)).toEqual({ start: '2026-01-01', end: '2026-06-30' });
  });

  it('YTD diverges from Post-TCL when calendar year advances', () => {
    const window = mkWindow({ floor: '2026-01-01', stamp: '2027-02-10' });
    const now = new Date('2027-02-10T00:00:00Z');

    expect(getPostTclRange(window)).toEqual({ start: '2026-01-01', end: '2027-02-10' });
    expect(getYtdRange(window, now)).toEqual({ start: '2027-01-01', end: '2027-02-10' });
  });

  it('YTD degenerate year returns null (button should be disabled)', () => {
    const window = mkWindow({ floor: '2026-01-01', stamp: '2026-06-30' });
    const now = new Date('2027-03-01T00:00:00Z');

    expect(getYtdRange(window, now)).toBeNull();
  });

  it('shipped presets always end at stamp with injected clock both directions', () => {
    const beforeStamp = mkWindow({ floor: '2026-01-01', stamp: '2026-06-30' });
    const afterStamp = mkWindow({ floor: '2026-01-01', stamp: '2027-02-10' });

    expect(getPostTclRange(beforeStamp)?.end).toBe('2026-06-30');
    expect(getYtdRange(beforeStamp, new Date('2026-03-15T00:00:00Z'))?.end).toBe('2026-06-30');

    expect(getPostTclRange(afterStamp)?.end).toBe('2027-02-10');
    expect(getYtdRange(afterStamp, new Date('2027-08-01T00:00:00Z'))?.end).toBe('2027-02-10');
  });
});
