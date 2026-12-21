// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import i18n from './i18n';
import { isMeasured, wireStateLabel } from './wireState';

describe('wireState helpers', () => {
  it('isMeasured is true only for Complete', () => {
    expect(isMeasured('Complete')).toBe(true);
    expect(isMeasured('Idle')).toBe(false);
    expect(isMeasured('Requested')).toBe(false);
    expect(isMeasured('Processing')).toBe(false);
    expect(isMeasured('Failed')).toBe(false);
    expect(isMeasured('Stale')).toBe(false);
    expect(isMeasured(null)).toBe(false);
    expect(isMeasured(undefined)).toBe(false);
  });

  it('wireStateLabel resolves capitalized wire states to common labels', () => {
    expect(wireStateLabel(i18n.t.bind(i18n), 'Idle')).toBe('Idle');
    expect(wireStateLabel(i18n.t.bind(i18n), 'Requested')).toBe('Requested');
    expect(wireStateLabel(i18n.t.bind(i18n), 'Processing')).toBe('Processing…');
    expect(wireStateLabel(i18n.t.bind(i18n), 'Failed')).toBe('Failed');
    expect(wireStateLabel(i18n.t.bind(i18n), 'Stale')).toBe('Stale');
    expect(wireStateLabel(i18n.t.bind(i18n), null)).toBe('Not available');
    expect(wireStateLabel(i18n.t.bind(i18n), undefined)).toBe('Not available');
  });

  it('negative control: naive key concat on capitalized enum falls back to raw key', () => {
    expect(i18n.t('wire.state.Processing', { ns: 'common' })).toBe('wire.state.Processing');
  });
});
