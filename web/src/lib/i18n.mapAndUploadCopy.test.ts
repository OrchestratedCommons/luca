// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';
import i18n, { resources } from './i18n';

const MT_LNGS = ['es', 'pt', 'fr', 'id'] as const;
const ALL_LNGS = ['en', ...MT_LNGS] as const;
const __dirname = dirname(fileURLToPath(import.meta.url));

const NO_COORDS_EXPECTED: Record<(typeof ALL_LNGS)[number], string> = {
  en: 'Loading location outline...',
  es: 'Cargando el contorno de la ubicación...',
  pt: 'Carregando o contorno do local...',
  fr: "Chargement du contour de l'emplacement...",
  id: 'Memuat garis besar lokasi...',
};

const LARGE_LISTS_EXPECTED: Record<(typeof ALL_LNGS)[number], string> = {
  en: 'This may take some time for large lists and locations.',
  es: 'Esto puede tardar algo de tiempo para listas y ubicaciones grandes.',
  pt: 'Isso pode levar algum tempo para listas e locais grandes.',
  fr: 'Cela peut prendre du temps pour les grandes listes et les emplacements.',
  id: 'Ini mungkin memerlukan waktu untuk daftar dan lokasi besar.',
};

const ANALYSING_HINT_EXPECTED: Record<(typeof ALL_LNGS)[number], string> = {
  en: 'Analyzing {{fileName}}. This may take some time for large lists and locations.',
  es: 'Analizando {{fileName}}. Esto puede tardar algo de tiempo para listas y ubicaciones grandes.',
  pt: 'Analisando {{fileName}}. Isso pode levar algum tempo para listas e locais grandes.',
  fr: 'Analyse de {{fileName}}. Cela peut prendre du temps pour les grandes listes et les emplacements.',
  id: 'Menganalisis {{fileName}}. Ini mungkin memerlukan waktu untuk daftar dan lokasi besar.',
};

function assertNoCoordsHasNoDemo(t: (k: string, o: Record<string, unknown>) => string): void {
  for (const lng of ALL_LNGS) {
    const value = t('view.noCoords', { ns: 'map', lng });
    expect(value, `noCoords still contains demo wording for ${lng}: ${value}`).not.toMatch(/d[eé]mo/i);
    expect(value).toBe(NO_COORDS_EXPECTED[lng]);
  }
}

describe('map.view.noCoords wording', () => {
  it('no locale uses demo/démonstration wording anymore', () => {
    assertNoCoordsHasNoDemo((k, o) => i18n.t(k, o));
  });

  it('MapView still reads the string from catalog (not hardcoded in TSX)', () => {
    const src = readFileSync(resolve(__dirname, '../components/MapView.tsx'), 'utf-8');
    expect(src).toContain("t('view.noCoords')");
    expect(src).not.toMatch(/Loading location outline/);
  });

  it('negative control uses cloned resources — reintroducing demo wording fails', () => {
    const mkT = (mutate: (catalogs: any) => void) => {
      const catalogs = structuredClone(resources) as any;
      mutate(catalogs);
      const inst = createInstance();
      inst.init({
        resources: catalogs,
        lng: 'en',
        fallbackLng: 'en',
        defaultNS: 'map',
        ns: Object.keys(catalogs.en ?? {}),
        initImmediate: false,
        interpolation: { escapeValue: false },
        returnNull: false,
        returnEmptyString: false,
      });
      return (k: string, o: Record<string, unknown>) => inst.t(k, o) as string;
    };

    const defectT = mkT((c) => {
      c.es.map.view.noCoords = 'Contorno demo en esta aplicación';
    });
    expect(() => assertNoCoordsHasNoDemo(defectT)).toThrow(/for es/);

    const cleanT = mkT(() => {});
    expect(() => assertNoCoordsHasNoDemo(cleanT)).not.toThrow();
  });
});

describe('lists upload copy', () => {
  it('all locale values were updated to the "large lists and locations" variant', () => {
    for (const lng of ALL_LNGS) {
      expect(i18n.t('upload.largeLists', { ns: 'lists', lng })).toBe(LARGE_LISTS_EXPECTED[lng]);
      expect((resources as any)[lng].lists.upload.analysingHint).toBe(ANALYSING_HINT_EXPECTED[lng]);
    }
  });

  it('non-EN locales differ byte-wise from EN for both keys', () => {
    const enLargeLists = i18n.t('upload.largeLists', { ns: 'lists', lng: 'en' });
    const enAnalysingHint = (resources as any).en.lists.upload.analysingHint;

    for (const lng of MT_LNGS) {
      expect(i18n.t('upload.largeLists', { ns: 'lists', lng })).not.toBe(enLargeLists);
      expect((resources as any)[lng].lists.upload.analysingHint).not.toBe(enAnalysingHint);
    }
  });

  it('analysingHint preserves {{fileName}} placeholder across all locales', () => {
    for (const lng of ALL_LNGS) {
      expect((resources as any)[lng].lists.upload.analysingHint).toContain('{{fileName}}');
    }
  });

  it('no locale still equals the pre-amendment EN phrase', () => {
    for (const lng of ALL_LNGS) {
      expect((resources as any)[lng].lists.upload.largeLists)
        .not.toBe('This may take some time for large lists.');
    }
  });
});
