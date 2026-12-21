// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import i18n, { resources, supportedLngs } from './i18n';

const TARGET_LANGS = ['es', 'pt', 'fr', 'id'] as const;
const NAMESPACES = ['common', 'map', 'alerts', 'lists', 'upload'] as const;

function flatKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    if (key === '_meta' && prefix === '') return [];
    const nextKey = prefix ? `${prefix}.${key}` : key;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? flatKeys(value as Record<string, unknown>, nextKey)
      : [nextKey];
  });
}

function flatStrings(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    if (key === '_meta' && prefix === '') return [];
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') return [`${nextKey}::${value}`];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return flatStrings(value as Record<string, unknown>, nextKey);
    }
    return [];
  });
}

describe('MT catalog key parity vs English', () => {
  for (const lng of TARGET_LANGS) {
    for (const ns of NAMESPACES) {
      it(`${lng}/${ns} mirrors en/${ns} exactly`, () => {
        const en = flatKeys((((resources as any).en?.[ns]) ?? {}) as Record<string, unknown>).sort();
        const tr = flatKeys((((resources as any)[lng]?.[ns]) ?? {}) as Record<string, unknown>).sort();
        expect(tr).toEqual(en);
      });
    }
  }
});

describe('MT provenance sentinel present for all translated files', () => {
  for (const lng of TARGET_LANGS) {
    for (const ns of NAMESPACES) {
      it(`${lng}/${ns} carries _meta.mt + provenance`, () => {
        expect((resources as any)[lng]?.[ns]?._meta).toMatchObject({
          mt: true,
          provenance: expect.stringContaining('llm-mt-firstpass'),
        });
      });
    }
  }
});

describe('MT marker on every loaded bundle', () => {
  it('non-en bundles carry _meta.mt and en carries no _meta', () => {
    for (const [lng, byNamespace] of Object.entries(resources)) {
      for (const [ns, catalog] of Object.entries(byNamespace as Record<string, Record<string, unknown>>)) {
        const meta = catalog?._meta;
        if (lng === 'en') {
          expect(meta, `en/${ns} must not carry _meta`).toBeUndefined();
        } else {
          expect(meta, `${lng}/${ns} is missing _meta.mt`).toMatchObject({ mt: true });
        }
      }
    }
  });
});

describe('byte-safety for do-not-translate tokens', () => {
  for (const lng of TARGET_LANGS) {
    it(`${lng} preserves protected tokens and glyphs`, () => {
      const catalogs = NAMESPACES.map((ns) => ((resources as any)[lng]?.[ns] ?? {}) as Record<string, unknown>);
      const joined = catalogs.flatMap((catalog) => flatStrings(catalog)).join('\n');

      expect(joined).toContain('SBTN');
      expect(joined).toContain('JRC');
      expect(joined).toContain('analysis.memory_budget_gb');
      expect(joined).toMatch(/(^|[^A-Za-z])ha([^A-Za-z]|$)/);
      expect(joined).toContain('{{fileName}}');
      expect(joined).toContain('—');
      expect(joined).toContain('–');
      expect(joined).toContain('…');

      expect((resources as any)[lng].map.surface.tooLarge.configKey).toBe('analysis.memory_budget_gb');
      expect((resources as any)[lng].lists.upload.analysingHint).toContain('{{fileName}}');
    });
  }
});

describe('new-key MT differs from EN', () => {
  it.each(supportedLngs.filter((lng) => lng !== 'en'))(
    'completeness.exportNotFinished differs from EN for %s',
    (lng) => {
      expect(i18n.t('completeness.exportNotFinished', { ns: 'common', lng })).not.toBe(
        i18n.t('completeness.exportNotFinished', { ns: 'common', lng: 'en' }),
      );
    },
  );
});

describe('supported locales include all MT targets', () => {
  it('glob discovery includes en + es/pt/fr/id', () => {
    expect([...supportedLngs].sort()).toEqual(['en', 'es', 'fr', 'id', 'pt']);
  });
});

// Five-locale parity for the disclosure keys. The keys must exist in all five locales and
// no non-en value may be byte-identical to en (an untranslated copy of the English text).
// Placeholders must be visibly marked: a dummy that merely differs from en would pass a
// differ-check while untranslated, so the build fails if the explicit `TODO-MT` sentinel
// survives in a shipped locale.
describe('disclosure keys exist in all five locales, translated', () => {
  const F7B_KEYS = ['view.refused', 'surface.substituted', 'surface.substitutedUnavailable'] as const;
  const mtLngs = supportedLngs.filter((lng) => lng !== 'en');

  for (const key of F7B_KEYS) {
    it(`key ${key} exists in all five locales`, () => {
      for (const lng of supportedLngs) {
        expect(i18n.exists(key, { ns: 'map', lng }), `${lng} is missing ${key}`).toBe(true);
      }
    });
  }

  it('no non-en value for either key is byte-identical to en (translated, not mirrored)', () => {
    for (const lng of mtLngs) {
      for (const key of F7B_KEYS) {
        const en = i18n.t(key, { ns: 'map', lng: 'en' });
        const tr = i18n.t(key, { ns: 'map', lng });
        expect(tr, `${lng} ${key} is byte-identical to en — untranslated`).not.toBe(en);
      }
    }
  });

  it('the TODO-MT placeholder sentinel never ships in a shipped locale', () => {
    for (const lng of supportedLngs) {
      for (const ns of NAMESPACES) {
        const strings = flatStrings((((resources as any)[lng]?.[ns]) ?? {}) as Record<string, unknown>);
        for (const s of strings) {
          expect(s, `${lng}/${ns} contains an unfilled TODO-MT placeholder`).not.toContain('TODO-MT');
        }
      }
    }
  });
});
