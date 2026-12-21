// SPDX-License-Identifier: Apache-2.0

// The one shared age helper: today / yesterday / N days ago (plural-aware) and the 7-day "old" threshold.

import { describe, expect, it } from 'vitest';
import i18n from './i18n';
import { ageOf } from './dataUsed';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const NOW = new Date('2026-12-20T15:00:00Z');

describe('ageOf', () => {
  it('T9 says today, yesterday and {{count}} days ago', () => {
    expect(ageOf(t, '2026-12-20T08:00:00Z', NOW).text).toBe(t('age.today'));
    expect(ageOf(t, '2026-12-19T23:00:00Z', NOW).text).toBe(t('age.yesterday'));
    expect(ageOf(t, '2026-12-18T00:00:00Z', NOW).text).toBe(t('age.daysAgo', { count: 2 }));
    expect(ageOf(t, '2026-12-18', NOW).text).toBe('2 days ago');
  });

  it('T9 old is false at 7 days and true at 8', () => {
    expect(ageOf(t, '2026-12-13', NOW)).toEqual({ text: '7 days ago', old: false });
    expect(ageOf(t, '2026-12-12', NOW)).toEqual({ text: '8 days ago', old: true });
  });
});
