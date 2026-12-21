// SPDX-License-Identifier: Apache-2.0
//
// Every key of the map-data and viz-grid clear texts exists in all five catalogs
// (`web/src/locales/{en,es,fr,id,pt}/map.json`) with the same placeholders, and the English values equal the table
// below verbatim. Keys are pinned here so one can never be added to one catalog without the others.
//
// Every ellipsis in these values is the single character U+2026, never three ASCII dots.

import { describe, expect, it } from 'vitest';

import i18n, { resources } from '../lib/i18n';

const LANGS = ['en', 'es', 'fr', 'id', 'pt'] as const;

/** The expected English texts, verbatim. */
const EN_VALUES: Record<string, string> = {
  'mapData.title': 'Map visualizations',
  'mapData.liveBadge': 'Live - applies when saved',
  'mapData.used': 'Stored map data: {{used}} of {{limit}} limit',
  'mapData.limitLabel': 'Limit (GB)',
  'mapData.saveLimit': 'Save limit',
  'mapData.byVersion': 'By data version:',
  'mapData.versionItem': '{{layer}} {{date}} {{size}}',
  'mapData.clearLists': 'Clear for selected Lists\u2026',
  'mapData.hardClearAll': 'Hard clear all map data\u2026',
  'mapData.neverExpire': 'Maps are kept until you clear them. They never expire.',
  'mapData.earlierFormat': 'Map data in an earlier format (not used): {{size}}',
  'mapData.damaged': 'Damaged map files: {{count}} ({{size}})',
  'mapData.clear': 'Clear',
  'mapData.listsDialogTitle': 'Clear for selected Lists',
  'mapData.listsDone': 'Cleared {{size}} of map data for {{count}} Lists.',
  'mapData.listsHardWarn':
    "Hard clear removes all map data in the selected Lists' areas, including data used by {{count}} other Lists: {{names}}. Their maps will recalculate when opened or tagged.",
  'mapData.allWarn':
    'Hard clear removes all stored map data for every List. Maps will recalculate when opened or tagged.',
  'mapData.allDone': 'Cleared {{size}} of map data.',
  'mapData.filesDone': 'Cleared {{size}} of map data ({{count}} files).',
  'mapData.failed': 'The map data could not be cleared. Nothing was removed.',
  'mapData.usageUnknown':
    "The map data could not be cleared because the Locations' areas could not be read. Nothing was removed.",
  // Three further texts: the partial-outcome clause, the Lists read failure and the unconfirmed-clear sentence.
  'mapData.partialRest': 'The rest could not be cleared.',
  'mapData.listsLoadError': 'The Lists could not be read.',
  'mapData.unconfirmed': 'The clear could not be confirmed. Re-reading the map data to check.',
  // The three unmeasured-figure keys: the two `mapData` ones here, and `vizgridClear.doneUnmeasured` further down
  // the table with its own section. `usedUnmeasured` keeps the `{{limit}}` placeholder, so a reader still sees the
  // live limit beside the honest words.
  'mapData.usedUnmeasured':
    'Stored map data: not fully measured (some files could not be read). Limit: {{limit}}',
  'mapData.freedUnmeasured': 'Cleared. The space freed could not be measured.',
  'vizgridClear.menu': 'Clear map data',
  'vizgridClear.clear': 'Clear',
  'vizgridClear.hardClearOpen': 'Hard clear\u2026',
  'vizgridClear.done': 'Cleared {{size}} of map data for this Location.',
  'vizgridClear.doneUnmeasured':
    'Cleared map data for this Location. The space freed could not be measured.',
  'vizgridClear.kept': '{{count}} cells shared with List {{names}} were kept.',
  'vizgridClear.unconfirmed': 'The clear could not be confirmed. Reloading the map to check.',
  'vizgridClear.hardWarn':
    "Hard clear removes all map data in this Location's area, including data used by {{count}} other Lists: {{names}}. Their maps will recalculate when opened or tagged.",
  'vizgridClear.cancel': 'Cancel',
  'vizgridClear.hardClear': 'Hard clear',
  'vizgridClear.hardWarnNone': "Hard clear removes all map data in this Location's area.",
  // The Clear chip's panel explanations: a control that explains itself before it is used, so each action states
  // what it does and the two clauses true of both are stated once.
  'vizgridClear.clearExplain':
    "Removes this Location's stored map data, except cells other Lists also use.",
  'vizgridClear.hardClearExplain':
    "Removes all map data in this Location's area, including data other Lists use, after a confirmation naming them.",
  'vizgridClear.keepExplain':
    'Neither removes the Location, its boundary or its results-table figures. The map recalculates the next time it is viewed.',
};

const REQUIRED_KEYS = Object.keys(EN_VALUES).sort();

/** Values with no word to translate: placeholders only. */
const ENGLISH_ONLY = new Set(['mapData.versionItem']);

const SUBTREES = ['mapData', 'vizgridClear'] as const;

function catalog(lng: string): Record<string, unknown> {
  return (((resources as Record<string, any>)[lng] ?? {}) as Record<string, unknown>).map as Record<string, unknown>;
}

function subtreeKeys(lng: string, subtree: string): string[] {
  const node = (catalog(lng)[subtree] ?? {}) as Record<string, unknown>;
  return Object.keys(node).map((key) => `${subtree}.${key}`);
}

function placeholders(value: string): string[] {
  return (value.match(/\{\{[^}]+\}\}/g) ?? []).sort();
}

describe('keys in five catalogs', () => {
  it('keys in five catalogs', () => {
    for (const lng of LANGS) {
      for (const key of REQUIRED_KEYS) {
        expect(i18n.exists(key, { ns: 'map', lng }), `${lng} is missing ${key}`).toBe(true);
        const value = i18n.t(key, { ns: 'map', lng });
        expect(typeof value, `${lng} ${key} is not a string`).toBe('string');
        expect(value.trim().length, `${lng} ${key} is empty`).toBeGreaterThan(0);
        expect(value, `${lng} ${key} rendered the raw key`).not.toBe(key);
      }
    }

    // The English values equal the table, byte for byte.
    for (const [key, expected] of Object.entries(EN_VALUES)) {
      expect(i18n.t(key, { ns: 'map', lng: 'en' }), `en ${key}`).toBe(expected);
    }

    // Every non-en catalog keeps the en placeholders byte-identical, and every translatable value
    // differs from English (a mirrored value is an untranslated string, not a translation).
    for (const lng of LANGS.filter((l) => l !== 'en')) {
      for (const key of REQUIRED_KEYS) {
        expect(
          placeholders(i18n.t(key, { ns: 'map', lng })),
          `${lng} ${key} placeholder drift`,
        ).toEqual(placeholders(EN_VALUES[key]));
        if (ENGLISH_ONLY.has(key)) continue;
        expect(i18n.t(key, { ns: 'map', lng }), `${lng} ${key} is byte-identical to en`).not.toBe(
          EN_VALUES[key],
        );
      }
    }

    // Every ellipsis in these values is U+2026, and no value carries the three ASCII dots.
    for (const lng of LANGS) {
      for (const key of REQUIRED_KEYS) {
        const value = i18n.t(key, { ns: 'map', lng });
        expect(value.includes('...'), `${lng} ${key} uses three ASCII dots`).toBe(false);
      }
    }
    expect(i18n.t('mapData.clearLists', { ns: 'map', lng: 'en' }).endsWith('\u2026')).toBe(true);
    expect(i18n.t('mapData.hardClearAll', { ns: 'map', lng: 'en' }).endsWith('\u2026')).toBe(true);
    expect(i18n.t('vizgridClear.hardClearOpen', { ns: 'map', lng: 'en' }).endsWith('\u2026')).toBe(true);

    // The required-key list covers the two subtrees exactly: no key is shipped untested, and none is
    // listed that the catalogs do not carry.
    const shipped = SUBTREES.flatMap((subtree) => subtreeKeys('en', subtree)).sort();
    expect(shipped).toEqual(REQUIRED_KEYS);

    // And the machine-translated catalogs carry the same key set as English (the parity test's rule, pinned here for
    // these subtrees so a one-catalog edit fails in this file).
    for (const lng of LANGS.filter((l) => l !== 'en')) {
      for (const subtree of SUBTREES) {
        expect(subtreeKeys(lng, subtree).sort(), `${lng}/${subtree}`).toEqual(
          subtreeKeys('en', subtree).sort(),
        );
      }
    }
  });
});
