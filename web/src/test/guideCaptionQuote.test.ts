// SPDX-License-Identifier: Apache-2.0
//
// The maps guide quotes the alerts-window caption word for word. The counted range is the caption the
// alerts date control shows, with each placeholder written as the guide placeholder for that language.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const LANGUAGES = [
  { lang: 'en', dir: '', placeholder: '<date>' },
  { lang: 'es', dir: 'es', placeholder: '<date>' },
  { lang: 'fr', dir: 'fr', placeholder: '<date>' },
  { lang: 'id', dir: 'id', placeholder: '<date>' },
  { lang: 'pt', dir: 'pt', placeholder: '<data>' },
] as const;

function catalogCaption(lang: string): string {
  const path = join(REPO_ROOT, 'web', 'src', 'locales', lang, 'alerts.json');
  const catalog = JSON.parse(readFileSync(path, 'utf-8')) as {
    window: { dataEndCaption: string };
  };
  return catalog.window.dataEndCaption;
}

function quotedCaptionInGuide(dir: string, prefix: string): string {
  const path = join(REPO_ROOT, 'docs', 'user-guide', dir, '04-maps.md');
  const lines = readFileSync(path, 'utf-8').split('\n');
  const line = lines.find((text) => text.includes(prefix) && text.includes('<'));
  if (!line) throw new Error(`No quoted caption starting with "${prefix}" in ${path}`);
  for (const match of line.matchAll(/"([^"]*)"/g)) {
    if (match[1].includes(prefix)) return match[1];
  }
  throw new Error(`No double-quoted caption on the line with "${prefix}" in ${path}`);
}

describe('the maps guide quotes the alerts data caption', () => {
  for (const { lang, dir, placeholder } of LANGUAGES) {
    it(`${lang}: the quoted caption is window.dataEndCaption with guide placeholders`, () => {
      const caption = catalogCaption(lang);
      const prefix = caption.split('{{floor}}')[0];
      const expected = caption
        .split('{{floor}}')
        .join(placeholder)
        .split('{{stamp}}')
        .join(placeholder);
      expect(quotedCaptionInGuide(dir, prefix)).toBe(expected);
    });
  }
});
