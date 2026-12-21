// SPDX-License-Identifier: Apache-2.0

// The "Data used" statement carries the WRI list check: the read date used, a failed check's cause, and every move.
// A run with no check keeps exactly the lines it had.

import { beforeEach, describe, expect, it } from 'vitest';
import i18n from './i18n';
import { dataUsedLines } from './dataUsed';
import type { DataUsed } from '../types/results';

const t = i18n.t.bind(i18n);

const base: DataUsed = {
  recorded: true,
  recorded_at: '2026-11-02T00:00:00Z',
  profile: { name: 'FY2025', state: 'applied', as_of: '2025-12-31' },
  datasets: [
    { dataset: 'int_dist', version_id: 'v1', date: '2026-11-01T00:00:00Z', date_kind: 'manifest_updatetime',
      source_kind: 's3', where: 's3', location: 's3://bucket/int_dist', hash: 'h1', currency_state: 'current', profile_name: 'FY2025' },
  ],
};

describe('dataUsedLines and the WRI list check', () => {
  beforeEach(() => { void i18n.changeLanguage('en'); });

  it('T6 adds the check, a failure cause and one line per move while keeping the dataset lines', () => {
    const plain = dataUsedLines(t, base);
    const lines = dataUsedLines(t, {
      ...base,
      list_check: {
        checked_at: null, ok: false, cause: 'manifest timed out', used_list_from: '2026-10-15T00:00:00Z',
        moved: [{ dataset: 'int_dist', old_location: 's3://bucket/v1', new_location: 's3://bucket/v2' }],
      },
    });
    expect(lines.slice(0, plain.length)).toEqual(plain);
    expect(lines).toContain("WRI list check failed: manifest timed out; used the list read 2026-10-15");
    const move = lines.find((line) => line.startsWith('Moved int_dist:')) ?? '';
    expect(move).toContain('s3://bucket/v1');
    expect(move).toContain('s3://bucket/v2');
  });

  it('a successful check names the read date', () => {
    const lines = dataUsedLines(t, {
      ...base,
      list_check: { checked_at: '2026-11-01T00:00:00Z', ok: true, cause: null, used_list_from: '2026-11-01T00:00:00Z', moved: [] },
    });
    expect(lines).toContain('WRI list read 2026-11-01');
  });

  it('control: no list_check returns exactly the lines it returned before', () => {
    expect(dataUsedLines(t, base)).toEqual(dataUsedLines(t, { ...base, list_check: undefined }));
    expect(dataUsedLines(t, { recorded: false, recorded_at: null, profile: null, datasets: [] }))
      .toEqual([t('dataUsed.notRecorded', { ns: 'common' })]);
  });
});
