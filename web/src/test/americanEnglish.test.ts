// SPDX-License-Identifier: Apache-2.0

// Operator ruling 2026-11-19: "OK, harmonize on American English for user-facing content, except where we are
// referring to sources that are of British origin. Developer notes and comments should remain in whatever
// language version they used." The check (web/scripts/check-i18n.mjs, the same one i18nGuard.test.ts runs over
// the web en catalog) also reads the server en catalog and the en user guide. A British-origin name or title is
// written in quotes and is not checked; keys, interpolation names and code spans are identifiers, not copy.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  britishSpellingsInEnValues,
  britishSpellingsInMarkdown,
  britishSpellingsInText,
} from '../../scripts/check-i18n.mjs';
import { WEB_ROOT } from './i18nGuard.testSupport';

const REPO_ROOT = join(WEB_ROOT, '..');

describe('American English in user-facing English text', () => {
  it('flags the words the ruling names, whole-word', () => {
    expect(britishSpellingsInText('Save the link in your favourites.')).toEqual(['favourites']);
    expect(britishSpellingsInText('A light-grey map.')).toEqual(['grey']);
    expect(britishSpellingsInText('the areas you are analysing')).toEqual(['analysing']);
    expect(britishSpellingsInText('with the same behaviour')).toEqual(['behaviour']);
    expect(britishSpellingsInText('Licence and provenance')).toEqual(['licence']);
  });

  it('does not flag a quoted British-origin name, a code span, or the US spelling', () => {
    expect(britishSpellingsInText('Data under the "Open Government Licence v3.0".')).toEqual([]);
    expect(britishSpellingsInText('Data under the “Open Government Licence”.')).toEqual([]);
    expect(britishSpellingsInText('The state `analysing` means the work goes on.')).toEqual([]);
    expect(britishSpellingsInText('Save the link in your favorites; the areas you analyze; a gray map.')).toEqual([]);
  });

  it('POSITIVE CONTROL: the guide collector flags a British word outside quotes and code, with its line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guide-en-gb-'));
    writeFileSync(
      join(dir, '01-page.md'),
      'Line one.\nSave it in your favourites.\n```\nfavourites in a code block\n```\nThe "Open Government Licence".\n',
      'utf-8',
    );
    const findings = britishSpellingsInMarkdown(dir);
    rmSync(dir, { recursive: true, force: true });
    expect(findings.map((f) => `${f.file}:${f.line}:${f.word}`)).toEqual(['01-page.md:2:favourites']);
  });

  it('the REAL en user guide carries no British spelling', () => {
    expect(britishSpellingsInMarkdown(join(REPO_ROOT, 'docs', 'user-guide'))).toEqual([]);
  });

  it('the REAL server en catalog (access-key pages) carries no British spelling', () => {
    expect(britishSpellingsInEnValues(join(REPO_ROOT, 'app', 'locales'), ['en.json'])).toEqual([]);
  });

  it('the REAL web en catalogs carry no British spelling with the full word list', () => {
    expect(britishSpellingsInEnValues(join(WEB_ROOT, 'src', 'locales', 'en'))).toEqual([]);
  });
});
