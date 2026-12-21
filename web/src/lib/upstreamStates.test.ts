// SPDX-License-Identifier: Apache-2.0
//
// The currency states are ONE vocabulary: the API schema, the web type, the status word, the currency sentence and
// the five shipped locales all name the same set. A state the API can emit but the schema lacks is a 500 on
// GET /api/settings/sources; a state the web knows but a locale lacks renders the raw key instead of a sentence.
// Original to LUC Analytics.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import i18n from './i18n';
import { cardStatus, currencySentence, STATUS_WORD_KEYS, usingLine } from './sourceCard';
import type { SourceConfigItem, UpstreamState } from '../types/results';

const LOCALES = ['en', 'es', 'pt', 'fr', 'id'] as const;
const STATES: UpstreamState[] = [
  'current',
  'stale',
  'moved',
  'not_checked',
  'unknown_origin',
  'check_failed',
  'no_manifest_match',
  'scan_pending',
];

function source(state: UpstreamState): SourceConfigItem {
  return {
    cfg_key: 'pixel_area',
    source_kind: 'local',
    location: '/data/v5/pixel_area.zarr',
    upstream: { state },
  } as unknown as SourceConfigItem;
}

describe('the currency states are one vocabulary', () => {
  it('every state has its settings.upstreamState sentence in all five locales', () => {
    for (const locale of LOCALES) {
      const common = JSON.parse(readFileSync(join(process.cwd(), 'src', 'locales', locale, 'common.json'), 'utf-8'));
      for (const state of STATES) {
        // a `current` card names the local or the S3 sentence, one of which every locale carries
        const keys = state === 'current' ? ['current_local', 'current_s3'] : [state];
        for (const key of keys) {
          expect(common.settings.upstreamState[key], `${locale} settings.upstreamState.${key}`).toBeTruthy();
        }
      }
    }
  });

  it('the two new states render their own sentence, never the raw key, and read "Not checked"', () => {
    const t = i18n.getFixedT('en', 'common') as unknown as TFunction;
    for (const state of ['no_manifest_match', 'scan_pending'] as const) {
      const sentence = currencySentence(t, source(state));
      expect(sentence).not.toBe(`settings.upstreamState.${state}`);
      expect(sentence.length).toBeGreaterThan(20);
      expect(cardStatus(source(state), null)).toBe('not_checked');
    }
  });

  it('a copy not yet compared with a manifest says exactly that, never "origin unknown"', () => {
    const t = i18n.getFixedT('en', 'common') as unknown as TFunction;
    const sentence = currencySentence(t, source('not_checked'));
    expect(sentence).toContain('WRI manifest');
    expect(sentence).not.toContain('UNKNOWN ORIGIN');
  });
});

describe('a dataset the WRI manifest does not list (an EF-like item)', () => {
  const t = i18n.getFixedT('en', 'common') as unknown as TFunction;
  const ef = (over: Record<string, unknown> = {}): SourceConfigItem => ({
    cfg_key: 'filtered_tcl_year', source_kind: 's3', location: 's3://b/x/filtered.tcl.year.v1.zarr/', manifest_entry_name: null,
    upstream: { state: 'unknown_origin' }, ...over,
  }) as unknown as SourceConfigItem;

  it('reads its own S3 path, "Not in the WRI manifest", and the neutral help sentence', () => {
    expect(usingLine(t, ef(), null)).toBe('Using: S3 path filtered.tcl.year.v1.zarr — billed per analysis');
    expect(usingLine(t, ef({ location: '/' }), null)).toBe('Using: S3 path / — billed per analysis');
    expect(cardStatus(ef(), null)).toBe('not_in_manifest');
    expect(cardStatus(ef({ manifest_entry_name: '' }), null)).toBe('not_in_manifest');
    expect(STATUS_WORD_KEYS.not_in_manifest).toBe('settings.card.statusNotInManifest');
    expect(t(STATUS_WORD_KEYS.not_in_manifest)).toBe('Not in the WRI manifest');
    expect(currencySentence(t, ef())).toBe("WRI's dataset list does not include this dataset, so the app cannot check for a newer version. It reads the location set for it.");
    // a no-entry LOCAL source reaches the same case
    expect(cardStatus(ef({ source_kind: 'local', location: '/d/x.zarr' }), null)).toBe('not_in_manifest');
  });

  it('a running or incomplete download still wins over the not-in-manifest word', () => {
    expect(cardStatus(ef(), { state: 'running' } as never)).toBe('downloading');
    expect(cardStatus(ef(), { state: 'paused' } as never)).toBe('not_checked');
  });

  it('every other state with no entry keeps its existing status', () => {
    expect(cardStatus(ef({ upstream: { state: 'check_failed' } }), null)).toBe('not_checked');
    expect(cardStatus(ef({ upstream: { state: 'current' } }), null)).toBe('up_to_date');
  });
});

describe('an entry-named dataset keeps the existing words for every one of the eight states', () => {
  const t = i18n.getFixedT('en', 'common') as unknown as TFunction;
  const named = (state: UpstreamState, kind: 's3' | 'local'): SourceConfigItem => ({
    cfg_key: 'pixel_area', source_kind: kind, location: kind === 's3' ? 's3://b/pixel.area.zarr' : '/d/pixel.area.zarr',
    manifest_entry_name: 'pixel_area_zarr', upstream: { state, entry_name: 'pixel_area_zarr' },
  }) as unknown as SourceConfigItem;
  const WORD: Record<UpstreamState, string> = {
    current: 'up_to_date', stale: 'newer', moved: 'newer', not_checked: 'not_checked', unknown_origin: 'not_checked',
    check_failed: 'not_checked', no_manifest_match: 'not_checked', scan_pending: 'not_checked',
  };

  it('status word per state', () => {
    for (const state of STATES) expect(cardStatus(named(state, 's3'), null), state).toBe(WORD[state]);
    for (const state of STATES) expect(cardStatus(named(state, 'local'), null), state).toBe(WORD[state]);
  });

  it('the using line and, for a local unknown_origin, the sentence stay as they were', () => {
    expect(usingLine(t, named('current', 's3'), null)).toBe(t('settings.card.usingS3'));
    expect(usingLine(t, named('current', 's3'), null)).toBe('Using: WRI online — billed per analysis');
    expect(currencySentence(t, named('unknown_origin', 'local'))).toContain('UNKNOWN ORIGIN');
    expect(t(STATUS_WORD_KEYS.not_checked)).toBe('Not checked');
  });
});

describe('a no-entry s3 source at WRI\'s published location', () => {
  const t = i18n.getFixedT('en', 'common') as unknown as TFunction;
  const PUB = 's3://gnw-monitoring-data/zarrs/filtered.tcl.year.v1.zarr';
  const item = (over: Record<string, unknown> = {}): SourceConfigItem => ({
    cfg_key: 'filtered_tcl_year', source_kind: 's3', location: PUB, manifest_entry_name: null, published_location: PUB,
    upstream: { state: 'unknown_origin' }, ...over,
  }) as unknown as SourceConfigItem;

  it('reads "WRI online (published copy)" (a trailing slash is ignored) and the status stays not_in_manifest', () => {
    expect(usingLine(t, item(), null)).toBe('Using: WRI online (published copy) — billed per analysis');
    expect(usingLine(t, item({ location: PUB + '/' }), null)).toBe('Using: WRI online (published copy) — billed per analysis');
    expect(cardStatus(item(), null)).toBe('not_in_manifest');
  });

  it('another path, or no published location, keeps the S3 path words', () => {
    expect(usingLine(t, item({ location: 's3://b/x/other.zarr' }), null)).toBe('Using: S3 path other.zarr — billed per analysis');
    expect(usingLine(t, item({ published_location: null }), null)).toBe('Using: S3 path filtered.tcl.year.v1.zarr — billed per analysis');
  });
});
