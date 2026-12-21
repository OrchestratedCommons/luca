// SPDX-License-Identifier: Apache-2.0

// Controlled-vocabulary catalog checks: key existence (naming any missing key), a drift/coverage
// guard derived from the backend enum sources (never hand-listed), the _meta.controlledVocab
// shape, and no catalog key for List Name / Commodity.
//
// Derivation note: the vocabularies are parsed out of the real Python sources at test
// time (src/test/backendVocabSources.ts) and fed to the real coverage function
// (lib/vocabCoverage.ts). Adding an 8th backend driver key, a third analysis tag, or a new
// phase/status Literal member therefore FAILS this suite rather than silently rendering raw
// English. See src/test/register/driverVocabulary.negativeControls.test.tsx for that proof driven end-to-end.

import { describe, expect, it } from 'vitest';
import { resources } from './i18n';
import { DRIVER_KEYS } from './drivers';
import { missingVocabKeys, requiredVocabKeys } from './vocabCoverage';
import {
  backendAnalysisTags,
  backendDriverKeys,
  backendLiteralMembers,
  backendVocabSources,
} from '../test/backendVocabSources';

const LOCALES = ['en', 'es', 'pt', 'fr', 'id'] as const;
const NON_EN = ['es', 'pt', 'fr', 'id'] as const;

const commonOf = (lng: string) => (resources as any)[lng]?.common;

function lookup(lng: string, path: string): unknown {
  return path
    .split('.')
    .reduce<any>((node, part) => (node == null ? undefined : node[part]), commonOf(lng));
}

describe('the enum contract is the single source (backend-derived)', () => {
  it('web DRIVER_KEYS mirrors app/results/drivers.py DRIVER_KEYS exactly (order included)', () => {
    expect([...DRIVER_KEYS]).toEqual(backendDriverKeys());
  });

  it('the backend vocabularies are the ones this spec claims to cover', () => {
    expect(backendDriverKeys()).toHaveLength(7);
    expect(backendAnalysisTags()).toEqual(['post2020', 'alerts']);
    expect(backendLiteralMembers('phase')).toEqual(['parse', 'analysis']);
    expect(backendLiteralMembers('status')).toEqual(['ok', 'error']);
  });

  for (const lng of LOCALES) {
    it(`${lng} covers every backend-derived vocabulary key`, () => {
      expect(missingVocabKeys(commonOf(lng), backendVocabSources())).toEqual([]);
    });
  }

  it('the derived requirement is 30 keys per locale (14 driver + 2 tags + 4 enums + 4 bindingTerm + 6 fixed)', () => {
    expect(requiredVocabKeys(backendVocabSources())).toHaveLength(30);
  });
});

describe('driver label + description exist in all 5 locales (70 strings)', () => {
  for (const lng of LOCALES) {
    it(`${lng} has drivers.<key>.label and .description for every backend driver key`, () => {
      const paths = backendDriverKeys().flatMap((k) => [
        `drivers.${k}.label`,
        `drivers.${k}.description`,
      ]);
      const missing = paths.filter((p) => typeof lookup(lng, p) !== 'string' || lookup(lng, p) === '');
      expect(paths).toHaveLength(14);
      expect(missing, `missing driver keys in ${lng}`).toEqual([]);
    });
  }

  it('the driver label/description string count is exactly 70 across the 5 locales', () => {
    const total = LOCALES.reduce(
      (sum, lng) =>
        sum +
        backendDriverKeys().filter((k) => typeof lookup(lng, `drivers.${k}.label`) === 'string').length +
        backendDriverKeys().filter((k) => typeof lookup(lng, `drivers.${k}.description`) === 'string').length,
      0,
    );
    expect(total).toBe(70);
  });

  it('the 7 EN labels are the canonical set (NOT the drivers.py DRIVER_LABELS values)', () => {
    expect(lookup('en', 'drivers.perm_agric.label')).toBe('Permanent agriculture');
    expect(lookup('en', 'drivers.hard_commod.label')).toBe('Hard commodities');
    expect(lookup('en', 'drivers.shift_cult.label')).toBe('Shifting cultivation');
    expect(lookup('en', 'drivers.logging.label')).toBe('Logging');
    expect(lookup('en', 'drivers.wildfire.label')).toBe('Wildfire');
    // ⚠ drivers.py still reads "Settlements & infrastructure"; the catalog is canonical.
    expect(lookup('en', 'drivers.settle_infra.label')).toBe('Settlements and infrastructure');
    expect(lookup('en', 'drivers.other_nat.label')).toBe('Other natural disturbances');
  });

  it('the 7 EN descriptions are the verbatim Sims 2025 definitions, not paraphrases', () => {
    expect(lookup('en', 'drivers.perm_agric.description')).toContain('which may include a fallow period');
    expect(lookup('en', 'drivers.hard_commod.description')).toContain(
      'flooding due to the construction of hydroelectric dams',
    );
    expect(lookup('en', 'drivers.shift_cult.description')).toContain('may involve use of fire');
    expect(lookup('en', 'drivers.logging.description')).toContain('salvage or sanitation logging');
    expect(lookup('en', 'drivers.wildfire.description')).toContain('e.g. lightning');
    expect(lookup('en', 'drivers.settle_infra.description')).toContain('not associated with other classes');
    expect(lookup('en', 'drivers.other_nat.description')).toContain('it is classified as logging');
  });

  it('the supplied label translations are verbatim (not re-MT-ed)', () => {
    expect(lookup('es', 'drivers.shift_cult.label')).toBe('Agricultura migratoria o itinerante');
    expect(lookup('pt', 'drivers.logging.label')).toBe('Manejo florestal / extração de madeira');
    expect(lookup('id', 'drivers.settle_infra.label')).toBe('Permukiman dan infrastruktur');
    expect(lookup('fr', 'drivers.hard_commod.label')).toBe('Produits de base industriels');
  });
});

describe('every locale differs from EN where it must', () => {
  for (const lng of NON_EN) {
    it(`${lng} translates all 7 labels (none left as the English string)`, () => {
      const untranslated = backendDriverKeys().filter(
        (k) => lookup(lng, `drivers.${k}.label`) === lookup('en', `drivers.${k}.label`),
      );
      // 'Agricultura permanente' (es/pt) legitimately differs from EN; nothing should match.
      expect(untranslated).toEqual([]);
    });

    it(`${lng} translates all 7 descriptions`, () => {
      const untranslated = backendDriverKeys().filter(
        (k) => lookup(lng, `drivers.${k}.description`) === lookup('en', `drivers.${k}.description`),
      );
      expect(untranslated).toEqual([]);
    });
  }
});

describe('interpolation placeholders survive translation', () => {
  it('every locale keeps {{label}} and {{pct}} in the composed dominant-driver templates', () => {
    for (const lng of LOCALES) {
      for (const key of ['drivers.dominant.single', 'drivers.dominant.mixedTop']) {
        expect(lookup(lng, key), `${lng}:${key}`).toContain('{{label}}');
        expect(lookup(lng, key), `${lng}:${key}`).toContain('{{pct}}');
      }
    }
  });
});

describe('provisional-MT provenance + Research-validation-pending marker', () => {
  for (const lng of NON_EN) {
    it(`${lng}/common carries the _meta.controlledVocab block with research_validated:false`, () => {
      const meta = commonOf(lng)?._meta;
      expect(meta).toMatchObject({
        mt: true,
        provenance: expect.stringContaining('llm-mt-firstpass'),
      });
      expect(meta.controlledVocab).toMatchObject({
        'drivers.label': {
          mt: false,
          source: expect.stringContaining('operator-supplied'),
          research_validated: false,
        },
        'drivers.description': { mt: true, research_validated: false },
        analysisTags: { mt: true, research_validated: false },
        enums: { mt: true, research_validated: false },
      });
    });
  }

  it('en/common carries no _meta block at all (nothing to mark provisional)', () => {
    expect(commonOf('en')?._meta).toBeUndefined();
  });
});

describe('no catalog key for List Name or Commodity values', () => {
  function flatKeyPaths(node: unknown, prefix = ''): string[] {
    if (node == null || typeof node !== 'object') return [prefix];
    return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
      flatKeyPaths(v, prefix ? `${prefix}.${k}` : k),
    );
  }

  for (const lng of LOCALES) {
    it(`${lng} has no commodity-value or list-name-value key in any namespace`, () => {
      const allPaths = Object.entries((resources as any)[lng] ?? {}).flatMap(([ns, catalog]) =>
        flatKeyPaths(catalog).map((p) => `${ns}:${p}`),
      );
      // `lists:table.colCommodity` is a COLUMN HEADER and stays; a `commodity.<value>` or
      // `listName.<value>` lookup map would mean the VALUES were being translated.
      const offenders = allPaths.filter((p) =>
        /(^|[.:])commodity\.[a-z]/i.test(p) || /(^|[.:])listName\.[a-z]/i.test(p),
      );
      expect(offenders).toEqual([]);
    });
  }
});
