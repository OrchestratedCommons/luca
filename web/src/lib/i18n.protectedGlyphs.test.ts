// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import i18n from './i18n';

const LANGS = ['es', 'pt', 'fr', 'id'] as const;
const GLYPH_CASES: Array<[string, string, string]> = [
  ['view.computing', 'map', '…'],
  ['view.computeGaveUp', 'map', '—'],
  ['surface.near', 'map', '—'],
  ['filters.nonContiguousCustom', 'map', '—'],
  ['info.post2020Sbtn.title', 'common', '—'],
  ['info.post2020Jrc.title', 'common', '—'],
  ['info.driversGroup.title', 'common', '–'],
  ['selector.tileBudget', 'map', '—'],
  ['drawer.saving', 'lists', '…'],
];

describe('MT protected-glyph preservation', () => {
  for (const [key, ns, glyph] of GLYPH_CASES) {
    it.each(LANGS)(`%s retains "${glyph}" in ${key}`, (lng) => {
      expect(i18n.t(key, { ns, lng })).toContain(glyph);
    });
  }
});
