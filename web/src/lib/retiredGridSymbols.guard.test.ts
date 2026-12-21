// SPDX-License-Identifier: Apache-2.0
//
// No reference to the removed client symbols remains in `web/src` and `tests/e2e` (the two removed
// `/grid` and `/render` endpoint readers, the deleted disposition module, the deleted analysis
// derivation and the retired meta switch key), and the e2e suites carry no legacy grid route arm.
// A grep run once by hand is a snapshot; this file makes it a standing check, with a positive
// control (the sweep reached real files), a synthetic offender (the rule can go red) and a
// self-exclusion (a watcher must not be its own subject: the tokens are ASSEMBLED at runtime,
// this file names none of them literally, and it is dropped from the population by its own path).

import { listRepoFiles } from '../test/repoFiles';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(HERE), '..', '..', '..');

/** The removed client symbols, assembled so no literal of them appears in this file (which the sweep would see). */
const RETIRED_SYMBOLS = [
  ['getLocation', 'Grid'].join(''),
  ['getLocation', 'Render'].join(''),
  ['grid', 'Disposition'].join(''),
  ['analysis', 'StateFor'].join(''),
  ['grid', '_', 'store'].join(''),
];

function tracked(rel: string): string[] {
  return listRepoFiles(REPO_ROOT, rel).map((f) => resolve(REPO_ROOT, f));
}

describe('the retired client symbols are gone', () => {
  it('no reference to a retired client symbol survives in web/src or tests/e2e', () => {
    const files = [...tracked('web/src'), ...tracked('tests/e2e')].filter((f) => f !== HERE);

    // POSITIVE CONTROL: the sweep reached a real corpus, so an empty offender list means something.
    expect(files.length, 'the sweep must reach real files').toBeGreaterThan(100);

    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf-8');
      for (const token of RETIRED_SYMBOLS) {
        if (new RegExp(`\\b${token}\\b`).test(text)) offenders.push(`${f}: ${token}`);
      }
    }
    expect(offenders, 'these must be DELETED, not merely unreachable').toEqual([]);

    // SYNTHETIC OFFENDER: the SAME rule reports a planted reference, so the sweep is not a sweep over nothing.
    const planted = `import { ${RETIRED_SYMBOLS[0]} } from './api/endpoints';`;
    expect(RETIRED_SYMBOLS.some((t) => new RegExp(`\\b${t}\\b`).test(planted))).toBe(true);
  });

  it('the e2e suites carry no legacy grid route arm', () => {
    const suites = tracked('tests/e2e').filter((f) => f.endsWith('.mjs'));
    expect(suites.length, 'the e2e corpus must not be empty').toBeGreaterThan(0);
    const offenders = suites.filter((f) => /['"]grid['"]/.test(readFileSync(f, 'utf-8')));
    expect(offenders, "the legacy 'grid' route arm is deleted with the route").toEqual([]);
  });
});
