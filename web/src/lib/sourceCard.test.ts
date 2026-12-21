// SPDX-License-Identifier: Apache-2.0
//
// The one module that turns a byte count into words on the Settings page, and the source-text
// control that keeps it the only one.
//
// `storedSizeText` gives the GB / MB / tiny / 0 MB words for numbers (the words the Settings
// "Local data" section prints) and the `sizeUnmeasured` words for `null`.
// No component on the Local data / map-data surfaces formats bytes itself: the list covers
// `MapClearDialog.tsx`, `SettingsMapData.tsx` and `LocationDetailDrawer.tsx`. The renderer that
// reads `storedSizeText` for a Location clear is `hooks/useVizClear.ts`, not the drawer; the
// drawer stays in the list for the absence check (it renders no byte count itself). The control
// reads the component's source, because the failure it prevents (a second formatter printing
// "0 MB" for an unmeasured figure) is a text shape, and the precedent is
// `web/src/hooks/useCaptureReadinessSource.test.tsx:179-184`.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import i18n from './i18n';
import * as sourceCard from './sourceCard';
import { ageOf } from './dataUsed';
import { storedSizeText } from './sourceCard';

const t = i18n.getFixedT('en', 'common') as unknown as TFunction;

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const KIB = 1024;

it('storedSizeText', () => {
  expect(storedSizeText(t, 2 * GIB)).toBe('2 GB');
  expect(storedSizeText(t, 5 * MIB)).toBe('5 MB');
  expect(storedSizeText(t, KIB)).toBe('Under 0.1 MB');
  expect(storedSizeText(t, 0)).toBe('0 MB');
  expect(storedSizeText(t, null)).toBe('Not fully measured');
});

it('storedSizeText reads the same words through any namespace', () => {
  // The map card's translator is bound to `map` and the drawer's to `['lists', 'map']`, so the
  // formatter names its `common` keys explicitly. Without that, both would render the raw key.
  const mapBound = i18n.getFixedT('en', 'map') as unknown as TFunction;
  expect(storedSizeText(mapBound, 5 * MIB)).toBe('5 MB');
  expect(storedSizeText(mapBound, null)).toBe('Not fully measured');
});

describe('no component formats bytes itself', () => {
  it('no component formats bytes itself', () => {
    // The files that render a byte count on the Local data / map-data surfaces. The drawer's clear
    // flow (and so its `storedSizeText` call) lives in `src/hooks/useVizClear.ts`; the drawer keeps
    // its place in the list below for the absence check only.
    const RENDERERS = [
      'src/components/SettingsLocalData.tsx',
      'src/components/SettingsVersionGroup.tsx',
      'src/components/SettingsMapData.tsx',
      'src/hooks/useVizClear.ts',
    ];
    const FILES = [...RENDERERS, 'src/components/MapClearDialog.tsx', 'src/components/LocationDetailDrawer.tsx'];
    // the four forbidden tokens: a local MB branch, the two byte-unit keys it reads, and the map card's own
    // formatter. `settings.localData.sizeGb` stays legal — `limitText` formats a typed GB limit, not bytes.
    const FORBIDDEN = [
      '1024 ** 2',
      "'settings.localData.sizeMb'",
      "'settings.localData.sizeTiny'",
      'mapDataSizeText',
    ];

    for (const file of FILES) {
      const src = readFileSync(join(process.cwd(), file), 'utf-8');
      for (const token of FORBIDDEN) {
        expect(src, `${file} formats bytes itself (${token})`).not.toContain(token);
      }
    }
    // The files that DO render a size read the one formatter. `MapClearDialog.tsx` renders none itself
    // (it takes `countOptions` only), so for it the absence above is the whole check.
    for (const file of RENDERERS) {
      const src = readFileSync(join(process.cwd(), file), 'utf-8');
      expect(src, `${file} does not read storedSizeText`).toContain('storedSizeText');
    }
  });
});

describe('one date form', () => {
  it('fmtDay and fmtMonth are gone', () => {
    const { execSync } = require('node:child_process') as typeof import('node:child_process');
    expect(Object.keys(sourceCard)).not.toContain('fmtDay');
    expect(Object.keys(sourceCard)).not.toContain('fmtMonth');
    const hits = execSync('grep -rlE "\\\\b(fmtDay|fmtMonth)\\\\b" src || true', { cwd: process.cwd() }).toString().trim();
    expect(hits.split('\n').filter((f) => f && !f.endsWith('sourceCard.test.ts') && !f.endsWith('SettingsLocalData.test.tsx'))).toEqual([]);
  });
});


describe('statusWord list currency', () => {
  const source = (over: Partial<import('../types/results').SourceConfigItem> = {}) => ({
    cfg_key: 'pixel_area', source_kind: 'local' as const, location: '/data/pixel_area.zarr', location_origin: 'store' as const,
    credential_origin: 'none' as const, credential_configured: false, username_configured: false,
    manifest_entry_name: 'pixel_area_zarr', manifest_read_at: '2026-12-03T08:00:00Z',
    upstream: { state: 'current' as const, entry_name: 'pixel_area_zarr' }, ...over,
  });

  it('T2 under applied Latest current reads Newest; otherwise Matches with date and age; no date stays honest', () => {
    const s = source();
    expect(sourceCard.statusWord(t, s, null, s.manifest_read_at, true))
      .toBe(t('settings.card.statusNewestLatest', { date: '2026-12-03' }));
    expect(sourceCard.statusWord(t, s, null, s.manifest_read_at, false))
      .toBe(t('settings.card.statusUpToDate', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text }));
    expect(sourceCard.statusWord(t, source({ manifest_read_at: null }), null, null, false))
      .toBe(t('settings.card.statusUpToDateNoDate'));
    expect(sourceCard.statusWord(t, source({ upstream: { state: 'stale', entry_name: 'pixel_area_zarr' } }), null, s.manifest_read_at, true))
      .toBe(t('settings.card.statusNewer'));
  });
});
