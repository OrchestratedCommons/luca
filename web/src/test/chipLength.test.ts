// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import en from '../locales/en/lists.json';
import es from '../locales/es/lists.json';
import fr from '../locales/fr/lists.json';
import id from '../locales/id/lists.json';
import pt from '../locales/pt/lists.json';

const locales = { en, es, fr, id, pt } as const;

const chipKeys = ['latitude', 'longitude', 'geometry', 'location_name', 'sizePairing'] as const;

describe('field-map chips', () => {
  it('are present and stay within 90 chars in all locales', () => {
    for (const [lng, catalog] of Object.entries(locales)) {
      const chips = (catalog as any)?.upload?.fieldMap?.chip ?? {};
      for (const key of chipKeys) {
        const text = chips[key];
        expect(typeof text, `${lng}.${key} missing`).toBe('string');
        expect((text as string).length, `${lng}.${key} too long`).toBeLessThanOrEqual(90);
      }
    }
  });
});
