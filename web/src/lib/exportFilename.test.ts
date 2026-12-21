// SPDX-License-Identifier: Apache-2.0
//
// Readable CSV download names. The helper is unit-tested on four properties: illegal
// characters removed, an empty result falling back to the id-based name, the length cap, and the
// `.data-used` sidecar pairing surviving the readable stem.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  importErrorsCsvFilename,
  listCsvFilename,
  locationCsvFilename,
  safeFileStem,
  MAX_STEM_LENGTH,
} from './exportFilename';
import { downloadCsv } from '../api/endpoints';

const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f\u007f]/;

describe('safeFileStem', () => {
  it('replaces every Windows/macOS/Linux-illegal character', () => {
    const stem = safeFileStem('a\\b/c:d*e?f"g<h>i|j');
    expect(stem).not.toMatch(ILLEGAL);
    expect(stem).toBe('a b c d e f g h i j');
  });

  it('replaces control characters with spaces (none survive in the name)', () => {
    const stem = safeFileStem('Br\u0000az\u001fil\u007f');
    expect(stem).not.toMatch(ILLEGAL);
    expect(stem).toBe('Br az il');
  });

  it('trims trailing dots and spaces (Windows strips them silently)', () => {
    expect(safeFileStem('  Brazil 10 plots. .  ')).toBe('Brazil 10 plots');
  });

  it('caps the stem length', () => {
    expect(safeFileStem('x'.repeat(400)).length).toBe(MAX_STEM_LENGTH);
  });

  it('a cut landing on a dot or space never leaves a Windows-stripped tail', () => {
    const stem = safeFileStem(`${'y'.repeat(MAX_STEM_LENGTH - 1)}.z`);
    expect(stem.length).toBeLessThanOrEqual(MAX_STEM_LENGTH);
    expect(stem).not.toMatch(/[. ]$/);
  });
});

describe('listCsvFilename', () => {
  it('names the download from the list name and analysis', () => {
    expect(listCsvFilename('Brazil 10 plots (2)', 'abc123', 'post2020'))
      .toBe('Brazil 10 plots (2) - post2020.csv');
    expect(listCsvFilename('Brazil 10 plots (2)', 'abc123', 'alerts'))
      .toBe('Brazil 10 plots (2) - alerts.csv');
  });

  it('makes an illegal-character list name safe', () => {
    const name = listCsvFilename('a/b:c*d?e"f<g>h|i\\j', 'abc123', 'post2020');
    expect(name).not.toMatch(ILLEGAL);
    expect(name.endsWith(' - post2020.csv')).toBe(true);
  });

  it('falls back to the current id-based name when the list name yields no stem', () => {
    expect(listCsvFilename('', 'abc123', 'post2020')).toBe('list-abc123-post2020.csv');
    expect(listCsvFilename(null, 'abc123', 'post2020')).toBe('list-abc123-post2020.csv');
    expect(listCsvFilename('   ', 'abc123', 'post2020')).toBe('list-abc123-post2020.csv');
    expect(listCsvFilename('///:::***', 'abc123', 'post2020')).toBe('list-abc123-post2020.csv');
  });

  it('caps the composed filename', () => {
    const name = listCsvFilename('z'.repeat(400), 'abc123', 'post2020');
    expect(name.length).toBeLessThanOrEqual(MAX_STEM_LENGTH + '.csv'.length);
  });

  it('a 200-char list name keeps the analysis suffix, so the two exports differ', () => {
    const long = 'L'.repeat(200);
    const post = listCsvFilename(long, 'abc123', 'post2020');
    const alerts = listCsvFilename(long, 'abc123', 'alerts');
    expect(post.endsWith(' - post2020.csv')).toBe(true);
    expect(alerts.endsWith(' - alerts.csv')).toBe(true);
    expect(post).not.toBe(alerts);
    expect(post.length).toBeLessThanOrEqual(MAX_STEM_LENGTH + '.csv'.length);
  });
});

describe('locationCsvFilename', () => {
  it('names the location download from the list name when it is at hand', () => {
    expect(locationCsvFilename('Brazil 10 plots (2)', 9))
      .toBe('Brazil 10 plots (2) - location 9 detail.csv');
  });

  it('keeps the pre-existing name when no list name is at hand', () => {
    expect(locationCsvFilename(undefined, 9)).toBe('location-9-detail.csv');
    expect(locationCsvFilename('', 9)).toBe('location-9-detail.csv');
  });

  it('a 200-char list name keeps the location id, so locations differ', () => {
    const long = 'L'.repeat(200);
    expect(locationCsvFilename(long, 9).endsWith(' - location 9 detail.csv')).toBe(true);
    expect(locationCsvFilename(long, 9)).not.toBe(locationCsvFilename(long, 10));
  });
});

describe('importErrorsCsvFilename', () => {
  it('names the error file from the list name and the localized denominator tail', () => {
    expect(importErrorsCsvFilename('Brazil plots', 'job1', '8 of 278 errors - 2026-10-27'))
      .toBe('Brazil plots - 8 of 278 errors - 2026-10-27.csv');
  });

  it('falls back to the job id when the list name yields no stem', () => {
    expect(importErrorsCsvFilename('', 'job1', '8 of 278 errors - 2026-10-27'))
      .toBe('import-errors-job1 - 8 of 278 errors - 2026-10-27.csv');
  });

  it('makes an illegal-character list name safe', () => {
    const name = importErrorsCsvFilename('a/b:c*d?e"f<g>h|i\\j', 'job1', '1 of 2 errors - 2026-10-27');
    expect(name).not.toMatch(ILLEGAL);
    expect(name.endsWith('.csv')).toBe(true);
  });
});

describe('the .data-used sidecar keeps the readable stem', () => {
  const downloads: string[] = [];

  beforeEach(() => {
    downloads.length = 0;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['a,b']) })));
    // jsdom lacks these:
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => 'blob:mock');
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('the sidecar keeps the readable stem with a .data-used suffix', async () => {
    const filename = listCsvFilename('Brazil 10 plots (2)', 'abc123', 'post2020');
    await downloadCsv('/api/lists/abc123/export?analysis=post2020', filename);
    expect(downloads).toEqual([
      'Brazil 10 plots (2) - post2020.csv',
      'Brazil 10 plots (2) - post2020.data-used.csv',
    ]);
  });
});
