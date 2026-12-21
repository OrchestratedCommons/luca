// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import i18n from './i18n';
import {
  UPLOAD_TAXONOMY_CODES,
  UPLOAD_RUNTIME_CODES,
  UPLOAD_CLIENT_CODES,
} from './uploadErrors';

const ALL_CODES = [
  ...UPLOAD_TAXONOMY_CODES,
  ...UPLOAD_RUNTIME_CODES,
  ...UPLOAD_CLIENT_CODES,
] as const;
const FALLBACKS = ['_fallback5xx', '_fallback4xx'] as const;
const SUBFIELDS = ['title', 'body', 'action'] as const;
const LANGS = ['es', 'pt', 'fr', 'id'] as const;

// Curated identicals: MT strings that legitimately equal EN.
const IDENTICAL_OK = new Set<string>([]);

describe('upload error MT differs from EN', () => {
  it.each(LANGS)('error copy differs from EN for %s', (lng) => {
    for (const code of ALL_CODES) {
      for (const field of SUBFIELDS) {
        const key = `errors.${code}.${field}`;
        if (IDENTICAL_OK.has(`upload:${key}:${lng}`)) continue;
        expect(i18n.t(key, { ns: 'upload', lng })).not.toBe(
          i18n.t(key, { ns: 'upload', lng: 'en' }),
        );
      }
    }
  });

  it.each(FALLBACKS)('fallback %s differs from EN in all locales', (fb) => {
    for (const lng of LANGS) {
      for (const field of SUBFIELDS) {
        const key = `errors.${fb}.${field}`;
        if (IDENTICAL_OK.has(`upload:${key}:${lng}`)) continue;
        expect(i18n.t(key, { ns: 'upload', lng })).not.toBe(
          i18n.t(key, { ns: 'upload', lng: 'en' }),
        );
      }
    }
  });

  it.each(LANGS)('em-dash preserved in _fallback5xx.body for %s (upload ns)', (lng) => {
    expect(i18n.t('errors._fallback5xx.body', { ns: 'upload', lng })).toContain('—');
  });
});
