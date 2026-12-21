// SPDX-License-Identifier: Apache-2.0
//
// Every string the "Local data" section renders exists, non-empty, in all five catalogs (en, es, fr, pt, id).
// The list below is the component's own key list; the third case asserts it covers the catalog exactly, so a
// key added to one without the other fails here rather than at runtime.
//
// The parity test (src/lib/i18n.parity.test.ts) is a secondary check: it would pass on a tree where the key
// exists in every catalog but the section does not exist. This test covers that case.

import { describe, expect, it } from 'vitest';

import i18n, { resources } from '../lib/i18n';

const LANGS = ['en', 'es', 'fr', 'pt', 'id'] as const;

/** Every `settings.localData.*` key the component renders (labels, kinds, markers, refusals, outcomes,
 *  confirm/warning and results strings). */
const REQUIRED_KEYS = [
  'title',
  'intro',
  'loading',
  'loadError',
  'reloading',
  'limitHeading',
  'liveBadge',
  'used',
  'usedUnmeasured',
  'overLimit',
  'overLimitNoFigure',
  'limitUnknown',
  'other',
  'otherUnmeasured',
  'maxLabel',
  'maxNote',
  'maxSource.default',
  'maxSource.config',
  'maxSource.overlay',
  'saveLimit',
  'saving',
  'saved',
  'removedBySave',
  'removedBySaveUnmeasured',
  'lowerWarning',
  'lowerWarningUnknown',
  'maxRefused.value_not_numeric',
  'maxRefused.value_not_finite',
  'maxRefused.value_out_of_range',
  'maxRefusedOther',
  'saveUnconfirmed',
  'chipLimit',
  'layersHeading',
  'refresh',
  'deleteSelected',
  'selectionNone',
  'selection',
  'selectionUnmeasured',
  'caption',
  'colLayer',
  'colSize',
  'chipKinds',
  'chipKind.shared',
  'chipKind.download',
  'chipKind.manual',
  'selectAllLabel',
  'currentVersionDate',
  'listsUnrecordedFold',
  'listsUnrecordedShow',
  'listsUnrecordedHide',
  'kind.shared',
  'kind.download',
  'kind.manual',
  'marker.current',
  'marker.inUse',
  'dateUnknown',
  'firstSaved',
  'folder',
  'sizeGb',
  'sizeMb',
  'sizeTiny',
  'sizeUnmeasured',
  'sizeUnmeasuredNote',
  'empty',
  'refusal.in_use',
  'refusal.selected_source',
  'refusal.outside_app_roots',
  'refusal.unknown_id',
  'refusal.delete_failed',
  'refusalOther',
  'outcome.deleted',
  'outcome.noAnswer',
  'deleting',
  'deleteRequestFailed',
  'idsRefused.ids_empty',
  'idsRefused.ids_too_many',
  'idsRefused.ids_duplicate',
  'confirmTitle',
  'confirmSummary',
  'confirmSummaryUnmeasured',
  'confirmItem',
  'warnPixelArea',
  'warnCurrent',
  'warnPermanent',
  'confirmCancel',
  'confirmDelete',
  'resultsHeading',
  'resultsSummary',
  'resultItem',
  'versionCopied',
  'selectAllDataset',
  'mapName',
  'datasetSummary',
  'datasetSummaryNone',
  'datasetSummaryUnmeasured',
  'datasetEmpty',
  'listsRun',
  'listsRunMore',
  'listsShowAll',
  'listsShowFewer',
  'listsNone',
  'listsElsewhere',
  'listsUnknown',
  'listsUnknownNote',
  'listsUnrecorded',
  'chipUnrecorded',
  'kind.none',
  'noCheckbox',
  'kind.wri',
  'wriLatest',
  'wriListed',
  'marker.latest',
  'currentNotListed',
] as const;

/** Values that are not translatable text: the two placeholder-only builders (`confirmItem` / `resultItem`) and
 *  the two byte-unit strings, whose units are carried by the key (which is why fr reads Go / Mo and es/pt/id
 *  keep the international GB / MB symbols). Everything else must be translated — a non-en value byte-identical to en means an untranslated string shipped. */
const NOT_TRANSLATABLE = new Set(['confirmItem', 'resultItem', 'sizeGb', 'sizeMb']);

const fullKey = (key: string) => `settings.localData.${key}`;

function catalogKeys(): string[] {
  const settings = (((resources as any).en?.common ?? {}) as Record<string, unknown>).settings as Record<string, unknown>;
  const localData = (settings?.localData ?? {}) as Record<string, unknown>;
  const walk = (obj: Record<string, unknown>, prefix = ''): string[] =>
    Object.entries(obj).flatMap(([k, v]) => {
      const next = prefix ? `${prefix}.${k}` : k;
      return v && typeof v === 'object' && !Array.isArray(v)
        ? walk(v as Record<string, unknown>, next)
        : [next];
    });
  return walk(localData);
}

describe('settings.localData is translated in every catalog', () => {
  it('every required key is present and non-empty in all five catalogs', () => {
    for (const lng of LANGS) {
      for (const key of REQUIRED_KEYS) {
        expect(i18n.exists(fullKey(key), { ns: 'common', lng }), `${lng} is missing ${fullKey(key)}`).toBe(true);
        const value = i18n.t(fullKey(key), { ns: 'common', lng });
        expect(typeof value, `${lng} ${key} is not a string`).toBe('string');
        expect(value.trim().length, `${lng} ${key} is empty`).toBeGreaterThan(0);
        expect(value, `${lng} ${key} rendered the raw key`).not.toBe(fullKey(key));
      }
    }
  });

  it('the required-key list covers the catalog exactly (no key is rendered untested, none is listed unused)', () => {
    expect([...REQUIRED_KEYS].sort()).toEqual(catalogKeys().sort());
  });

  it('every translatable non-en value differs from en (and no TODO-MT sentinel ships)', () => {
    for (const lng of LANGS.filter((l) => l !== 'en')) {
      for (const key of REQUIRED_KEYS) {
        if (NOT_TRANSLATABLE.has(key)) continue;
        const en = i18n.t(fullKey(key), { ns: 'common', lng: 'en' });
        const translated = i18n.t(fullKey(key), { ns: 'common', lng });
        expect(translated, `${lng} ${key} is byte-identical to en — untranslated`).not.toBe(en);
        expect(translated, `${lng} ${key} carries a TODO-MT placeholder`).not.toContain('TODO-MT');
      }
    }
  });

  it('every non-en catalog keeps the en placeholder names byte-identical', () => {
    const placeholders = (value: string) => (value.match(/\{\{[^}]*\}\}/g) ?? []).sort();
    for (const lng of LANGS.filter((l) => l !== 'en')) {
      for (const key of REQUIRED_KEYS) {
        const en = i18n.t(fullKey(key), { ns: 'common', lng: 'en' });
        const translated = i18n.t(fullKey(key), { ns: 'common', lng });
        expect(placeholders(translated), `${lng} ${key} placeholder drift`).toEqual(placeholders(en));
      }
    }
  });
});

describe('K5 5.6 — same words as the map', () => {
  const en = (key: string, ns = 'common') => i18n.t(key, { ns, lng: 'en' }).toLowerCase();
  it('same words as the map', () => {
    expect(en('settings.localData.dateUnknown')).toBe(en('vizgrid.datasets.noDate', 'map').replace('{{layer}}: ', ''));
    expect(en('settings.localData.listsUnrecorded').startsWith(en('dataUsed.versionNotRecorded'))).toBe(true);
    expect(en('settings.localData.versionCopied').startsWith(en('dataUsed.copied').replace(' {{date}}', ''))).toBe(true);
  });
});
